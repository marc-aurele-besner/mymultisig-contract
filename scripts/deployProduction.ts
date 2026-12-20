// Production deployment: the three wallet deployers and the factory, each deployed through
// Arachnid's deterministic deployment proxy with a fixed salt, so the factory, the deployers and
// therefore every `createDeterministic*` wallet address are identical on every chain.
//
//   DRY_RUN=1 npx hardhat run scripts/deployProduction.ts --network <net>   (dry run)
//   npx hardhat run scripts/deployProduction.ts --network <net>             (live)
//
// `hardhat run` forwards no extra CLI arguments to the script, so options are environment variables:
//   DRY_RUN=1      dry run (see below)
//   SKIP_SMOKE=1   skip the smoke test
//   SKIP_VERIFY=1  skip Etherscan / Sourcify verification
//
// - Every address is predicted and printed before anything is sent.
// - Idempotent: a contract that already has code at its predicted address is verified, not redeployed.
// - After deploying, runtime code hashes and the factory immutables are checked, then a smoke test
//   creates a simple and an extended wallet and executes one 0-value transaction on each.
// - Source is verified on the block explorer (Etherscan) and on Sourcify.
// - `DRY_RUN=1` on an `*Fork` network runs the whole flow against a simulated fork, nothing is
//   broadcast. On a live network it only prints predictions and what already exists.
//
// - A live run refuses to start unless the git working tree is clean and HEAD carries a release tag
//   vX.Y.Z. Dry runs, the simulated network, local chains and *Fork networks skip that gate.
// - On a live network the factory and the three deployers are each recorded in contractsAddressDeployed.json
//   and contractsAddressDeployedHistory.json right after their own deploy, with build metadata (commit,
//   tag, solc settings, runtime code hash, deployer, block). Nothing is written on simulated, local,
//   *Fork or dry runs, and a contract with no known deployer or block is never written.
//
// `scripts/deploy.ts` stays the local-development deploy. See docs/DEPLOYMENT.md.
import hre from 'hardhat'
import { verifyContract } from '@nomicfoundation/hardhat-verify/verify'
import { AbiCoder, concat, getBytes, hexlify, Interface, keccak256, toUtf8Bytes } from 'ethers'
import constants from '../constants'
import extendedConstants from '../constants/extended'
import {
  CREATE2_PROXY_CODE_HASH,
  CREATE2_PROXY_RUNTIME_CODE,
  deploymentSalt,
  predictCreate2Address,
  proxyCalldata,
} from './lib/create2'
import { ADDRESS_BOOK_FILES, isLocalNetworkName, isRecorded, recordDeployment } from './lib/addressBook'
import { buildMetadata, readSolcBuild } from './lib/buildMetadata'
import { enforceReleaseGate } from './lib/releaseGate'
import { resolveHardwareSigner } from './lib/hardwareSigner'

const DRY_RUN = process.env.DRY_RUN === '1'
const SKIP_SMOKE = process.env.SKIP_SMOKE === '1'
const SKIP_VERIFY = process.env.SKIP_VERIFY === '1'

const connection = await hre.network.getOrCreate()
const { ethers } = connection
const PROXY = extendedConstants.CANONICAL_CREATE2_DEPLOYER
const SIMULATED = (connection as any).networkConfig.type === 'edr-simulated'
const LOCAL_CHAIN_IDS = new Set([31337, 9999])

interface Step {
  name: string
  fqn: string
  ctorArgs: string[]
  salt: string
  initCode: string
  address: string
  deployedBytecode: string
  immutableRanges: { start: number; length: number }[]
  state: 'missing' | 'exists' | 'deployed'
  deployedBy?: { from: string; blockHash: string; blockNumber: number }
}

const failures: string[] = []
const fail = (message: string) => {
  failures.push(message)
  console.error(`  FAIL ${message}`)
}

// Runtime code with its immutable slots zeroed, so the code on chain (immutables filled in at
// deploy time) can be compared with the compiled artifact (immutables empty).
function maskImmutables(code: string, ranges: { start: number; length: number }[]): string {
  const bytes = getBytes(code)
  for (const { start, length } of ranges) bytes.fill(0, start, start + length)
  return hexlify(bytes)
}

async function buildStep(name: string, ctorArgs: string[]): Promise<Step> {
  const artifact: any = await hre.artifacts.readArtifact(name)
  const iface = new Interface(artifact.abi)
  const initCode = concat([artifact.bytecode, iface.encodeDeploy(ctorArgs)])
  const salt = deploymentSalt(name)
  const refs: Record<string, { start: number; length: number }[]> = artifact.immutableReferences ?? {}
  return {
    name,
    fqn: `${artifact.sourceName}:${name}`,
    ctorArgs,
    salt,
    initCode,
    address: predictCreate2Address(salt, initCode),
    deployedBytecode: artifact.deployedBytecode,
    immutableRanges: Object.values(refs).flat(),
    state: 'missing',
  }
}

async function main() {
  const provider = ethers.provider
  const network = await provider.getNetwork()
  const chainId = Number(network.chainId)
  const live = !DRY_RUN && !SIMULATED && !LOCAL_CHAIN_IDS.has(chainId) && !isLocalNetworkName(connection.networkName)

  // Release gate, before anything is signed or sent.
  const gate = enforceReleaseGate({
    dryRun: DRY_RUN,
    simulated: SIMULATED,
    chainId,
    networkName: connection.networkName,
    localChainIds: LOCAL_CHAIN_IDS,
    isLocalNetworkName,
    // The live run writes these itself after each deploy; a re-run must not count them as dirty.
    allowedChanges: ADDRESS_BOOK_FILES,
  })
  if (gate.skipped) {
    console.log(
      `Release gate skipped (dry run, simulated, local or fork network)${gate.messages.map((m) => `\n  warning: ${m}`).join('')}`,
    )
  } else console.log(`Release gate ok: ${gate.tag} at ${gate.commit}`)
  // Settings of the build profile the artifacts were compiled with (hardhat's own `production` profile differs from `default`).
  const solc = readSolcBuild((hre as any).config.solidity, (hre as any).globalOptions?.buildProfile ?? 'default')

  const [signer] = await ethers.getSigners()
  if (!signer) throw new Error('No signer available on this network')
  await resolveHardwareSigner(connection, ethers)

  console.log(`Network ${connection.networkName} (chain ${chainId}), deployer ${signer.address}`)
  console.log(
    `Mode: ${DRY_RUN ? (SIMULATED ? 'dry run (simulated, nothing broadcast)' : 'dry run (read only)') : 'LIVE'}`,
  )
  if (SIMULATED && !DRY_RUN)
    throw new Error('Simulated networks only run with DRY_RUN=1: refusing so no live run is assumed')
  if (!SIMULATED && DRY_RUN)
    console.log('Read-only dry run: pass an *Fork network to also run the deployment and smoke test')

  // The proxy must be on the chain; a simulated network without it gets it injected.
  let proxyCode = await provider.getCode(PROXY)
  if (proxyCode === '0x') {
    if (!SIMULATED) throw new Error(`The CREATE2 proxy ${PROXY} has no code on chain ${chainId}: deploy it first`)
    await provider.send('hardhat_setCode', [PROXY, CREATE2_PROXY_RUNTIME_CODE])
    proxyCode = await provider.getCode(PROXY)
  }
  if (keccak256(proxyCode) !== CREATE2_PROXY_CODE_HASH) throw new Error(`Unexpected code at the CREATE2 proxy ${PROXY}`)

  // Predict every address up front: each address depends only on init code, which is fixed
  // by the artifacts and the (already predicted) addresses of the contracts it points to.
  const simple = await buildStep('MyMultiSigDeployer', [])
  const extended = await buildStep('MyMultiSigExtendedDeployer', [])
  const advanced = await buildStep('MyMultiSigAdvancedDeployer', [extended.address])
  const factory = await buildStep('MyMultiSigFactory', [simple.address, extended.address, advanced.address])
  const steps = [simple, extended, advanced, factory]

  for (const step of steps) {
    step.state = (await provider.getCode(step.address)) === '0x' ? 'missing' : 'exists'
  }

  console.log(`\nCREATE2 proxy: ${PROXY}`)
  console.log(`Factory salt:  ${hexlify(extendedConstants.FACTORY_SALT)}`)
  console.log('\nPredicted addresses:')
  for (const step of steps)
    console.log(
      `  ${step.name.padEnd(28)} ${step.address}  salt ${step.salt}  [${step.state === 'exists' ? 'already deployed' : 'to deploy'}]`,
    )

  if (DRY_RUN && !SIMULATED) {
    console.log('\nRead-only dry run complete: nothing sent.')
    return
  }

  // Deploy what is missing, in dependency order.
  for (const step of steps) {
    if (step.state === 'exists') continue
    console.log(`\nDeploying ${step.name} to ${step.address}...`)
    const tx = await signer.sendTransaction({ to: PROXY, data: proxyCalldata(step.salt, step.initCode) })
    const receipt = await tx.wait()
    console.log(`  tx ${tx.hash} (gas ${receipt?.gasUsed})`)
    if ((await provider.getCode(step.address)) === '0x')
      throw new Error(`${step.name}: no code at ${step.address} after the deploy`)
    step.state = 'deployed'
    step.deployedBy = {
      from: signer.address,
      blockHash: receipt?.blockHash ?? '',
      blockNumber: receipt?.blockNumber ?? 0,
    }
    if (live) await recordStep(step, factory, connection.networkName, chainId, gate, solc)
  }

  // A contract found already deployed keeps the entry that is recorded for it. Without one, its
  // deployer and block are unknown, so nothing is written for it.
  if (live)
    for (const step of steps)
      if (step.state === 'exists' && !isRecorded(step.name, connection.networkName, step.address))
        console.warn(
          `  warning: ${step.name} at ${step.address} is already deployed but has no address book entry: not recorded (deployer and block unknown); add it by hand from its creation transaction`,
        )

  // Check what is on chain against the artifacts and the expected wiring.
  console.log('\nChecking deployments:')
  for (const step of steps) {
    const onChain = await provider.getCode(step.address)
    const expectedHash = keccak256(maskImmutables(step.deployedBytecode, step.immutableRanges))
    const actualHash = keccak256(maskImmutables(onChain, step.immutableRanges))
    if (expectedHash === actualHash) console.log(`  ok   ${step.name} code hash ${actualHash}`)
    else fail(`${step.name} code hash ${actualHash} differs from the artifact (${expectedHash})`)
  }
  const factoryContract = await ethers.getContractAt('MyMultiSigFactory', factory.address)
  const wiring: [string, string, string][] = [
    ['myMultiSigDeployer', await factoryContract.myMultiSigDeployer(), simple.address],
    ['myMultiSigExtendedDeployer', await factoryContract.myMultiSigExtendedDeployer(), extended.address],
    ['myMultiSigAdvancedDeployer', await factoryContract.myMultiSigAdvancedDeployer(), advanced.address],
  ]
  const advancedContract = await ethers.getContractAt('MyMultiSigAdvancedDeployer', advanced.address)
  wiring.push(['advancedDeployer.extendedDeployer', await advancedContract.extendedDeployer(), extended.address])
  for (const [label, actual, expected] of wiring) {
    if (actual.toLowerCase() === expected.toLowerCase()) console.log(`  ok   ${label} = ${actual}`)
    else fail(`${label} is ${actual}, expected ${expected}`)
  }
  const version = await factoryContract.version()
  if (version === constants.CONTRACT_VERSION) console.log(`  ok   factory version ${version}`)
  else fail(`factory version ${version}, expected ${constants.CONTRACT_VERSION}`)

  if (failures.length > 0) throw new Error(`Deployment checks failed:\n  ${failures.join('\n  ')}`)

  if (SKIP_SMOKE) console.log('\nSmoke test skipped (SKIP_SMOKE=1)')
  else await smokeTest(factoryContract, signer, chainId)

  if (SKIP_VERIFY || SIMULATED || LOCAL_CHAIN_IDS.has(chainId)) {
    console.log('\nSource verification skipped')
  } else {
    await verifyAll(steps)
  }

  console.log(
    live
      ? '\nAddress book: each contract was recorded right after its deploy (contractsAddressDeployed.json, contractsAddressDeployedHistory.json)'
      : '\nAddress book not updated (dry run, simulated, local or fork network)',
  )

  console.log('\nSummary:')
  for (const step of steps) console.log(`  ${step.name.padEnd(28)} ${step.address}  (${step.state})`)
  if (failures.length > 0) process.exitCode = 1
}

// Live networks only, called right after a step's own deploy so an interrupted run keeps what it
// deployed. Writes the entry with the build metadata read from git, the hardhat config and the chain.
async function recordStep(
  step: Step,
  factory: Step,
  netName: string,
  chainId: number,
  gate: { commit: string; tag: string },
  solc: ReturnType<typeof readSolcBuild>,
) {
  const by = step.deployedBy
  if (!by) throw new Error(`${step.name}: no deploy transaction to record`)
  const build = buildMetadata(gate.commit, gate.tag, solc, await ethers.provider.getCode(step.address))
  const outcome = recordDeployment({
    name: step.name,
    address: step.address,
    network: netName,
    chainId,
    deployer: by.from,
    blockHash: by.blockHash,
    blockNumber: by.blockNumber,
    tag: gate.tag,
    extra: { ...(step === factory ? { factoryName: step.name } : {}), create2: true, salt: step.salt, build },
  })
  console.log(`  address book: ${step.name} ${outcome}`)
}

const SIGNATURE_TYPE_BASE = [
  { name: 'to', type: 'address' },
  { name: 'value', type: 'uint256' },
  { name: 'data', type: 'bytes' },
  { name: 'gas', type: 'uint256' },
  { name: 'nonce', type: 'uint96' },
  { name: 'validUntil', type: 'uint256' },
]
const SIGNATURE_TYPE_EXTENDED = [...SIGNATURE_TYPE_BASE, { name: 'operation', type: 'uint8' }]
const SMOKE_GAS = 100_000n

// Signs and executes one 0-value call to the signer itself, with the signer as sole owner.
async function execZeroValue(wallet: any, signer: any, chainId: number, extended: boolean) {
  const to = signer.address
  const nonce: bigint = await wallet.nonce()
  const message: any = { to, value: 0n, data: '0x', gas: SMOKE_GAS, nonce, validUntil: 0n }
  if (extended) message.operation = 0
  const sig = await signer.signTypedData(
    {
      name: await wallet.name(),
      version: await wallet.version(),
      chainId,
      verifyingContract: await wallet.getAddress(),
    },
    { Transaction: extended ? SIGNATURE_TYPE_EXTENDED : SIGNATURE_TYPE_BASE },
    message,
  )
  const votes = AbiCoder.defaultAbiCoder().encode(['tuple(address owner, bytes sig)[]'], [[{ owner: to, sig }]])
  const tx = extended
    ? await wallet['execTransaction(address,uint256,bytes,uint256,uint256,uint256,uint8,bytes)'](
        to,
        0n,
        '0x',
        SMOKE_GAS,
        nonce,
        0n,
        0,
        votes,
      )
    : await wallet['execTransaction(address,uint256,bytes,uint256,bytes)'](to, 0n, '0x', SMOKE_GAS, votes)
  const receipt = await tx.wait()
  const executed = receipt.logs.some((log: any) => wallet.interface.parseLog(log)?.name === 'TransactionExecuted')
  if (!executed) throw new Error(`No TransactionExecuted event in ${tx.hash}`)
  if ((await wallet.nonce()) !== nonce + 1n) throw new Error(`Wallet nonce did not advance after ${tx.hash}`)
  console.log(`  ok   executed 0-value tx ${tx.hash}`)
}

async function smokeTest(factory: any, signer: any, chainId: number) {
  console.log('\nSmoke test (wallets owned by the deployer, threshold 1):')
  const owners = [signer.address]
  const connected = factory.connect(signer)
  const salt = (label: string) => keccak256(toUtf8Bytes(`mymultisig.app/smoke-test/${label}`))
  const provider = ethers.provider

  const simpleSalt = salt('simple')
  const simpleAddress = await connected.predictMultiSigAddress(signer.address, 'Smoke Simple', owners, 1, simpleSalt)
  if ((await provider.getCode(simpleAddress)) === '0x') {
    const tx = await connected.createDeterministicMultiSig('Smoke Simple', owners, 1, simpleSalt)
    await tx.wait()
    console.log(`  created simple wallet ${simpleAddress} (${tx.hash})`)
  } else console.log(`  reusing simple wallet ${simpleAddress}`)
  if (!(await factory.isFromFactory(simpleAddress))) throw new Error(`Factory does not list ${simpleAddress}`)
  await execZeroValue(await ethers.getContractAt('MyMultiSig', simpleAddress, signer), signer, chainId, false)

  const extendedSalt = salt('extended')
  const extendedArgs = ['Smoke Extended', owners, 1, false, extendedConstants.ENTRY_POINT_V07_ADDRESS]
  const extendedAddress = await connected.predictMyMultiSigExtendedAddress(
    signer.address,
    ...extendedArgs,
    extendedSalt,
  )
  if ((await provider.getCode(extendedAddress)) === '0x') {
    const tx = await connected.createDeterministicMyMultiSigExtended(...extendedArgs, extendedSalt)
    await tx.wait()
    console.log(`  created extended wallet ${extendedAddress} (${tx.hash})`)
  } else console.log(`  reusing extended wallet ${extendedAddress}`)
  if (!(await factory.isFromFactory(extendedAddress))) throw new Error(`Factory does not list ${extendedAddress}`)
  await execZeroValue(await ethers.getContractAt('MyMultiSigExtended', extendedAddress, signer), signer, chainId, true)
}

// Etherscan-family explorer and Sourcify. A provider failing is reported and fails the run at the
// end, but does not stop the other provider from being tried.
async function verifyAll(steps: Step[]) {
  console.log('\nVerifying source:')
  for (const step of steps) {
    for (const provider of ['etherscan', 'sourcify'] as const) {
      try {
        await verifyContract(
          { address: step.address, constructorArgs: step.ctorArgs, contract: step.fqn, provider },
          hre,
        )
        console.log(`  ok   ${step.name} on ${provider}`)
      } catch (error: any) {
        fail(`${step.name} on ${provider}: ${error?.message ?? error}`)
      }
    }
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
