import { network } from 'hardhat'
import Helper from '../test/shared'
import extendedConstants from '../constants/extended'
import { resolveHardwareSigner } from './lib/hardwareSigner'

const connection = await network.getOrCreate()
const { ethers } = connection

let provider: any
let owner01: any
let owner02: any
let owner03: any
let user01: any
let user02: any
let user03: any
let deployment: any
let contract: any

async function main() {
  let ownerAddresses: string[]
  let threshold = 2

  const hardwareSigner = await resolveHardwareSigner(connection, ethers)
  if (hardwareSigner) {
    // The factory takes no owners; the address book records the hardware deployer only.
    ownerAddresses = [hardwareSigner.address]
    threshold = 1
  } else {
    ;[provider, owner01, owner02, owner03, user01, user02, user03] = await Helper.setupProviderAndAccount()
    ownerAddresses = [owner01.address, owner02.address, owner03.address]
  }

  console.log('Owners: ', ...ownerAddresses)

  deployment = await Helper.setupContract(Helper.CONTRACT_FACTORY_NAME, ownerAddresses, threshold, true)
  contract = deployment.contract

  // The factory delegates the actual `new MyMultiSig(...)` /
  // `new MyMultiSigExtended(...)` work to two tiny helper deployer contracts
  // so it doesn't have to embed their bytecode. Surface their addresses so
  // the operator can verify the deployment matches the artifacts.
  const factoryAddress = contract.target
  const myMultiSigDeployer = await ethers.getContractAt('MyMultiSigDeployer', await contract.myMultiSigDeployer())
  const myMultiSigExtendedDeployer = await ethers.getContractAt(
    'MyMultiSigExtendedDeployer',
    await contract.myMultiSigExtendedDeployer(),
  )

  console.log(`Contract MyMultiSig Factory deployed to ${factoryAddress}`)
  console.log(`  -> MyMultiSigDeployer:        ${myMultiSigDeployer.target}`)
  console.log(`  -> MyMultiSigExtendedDeployer: ${myMultiSigExtendedDeployer.target}`)
  console.log(`v0.5.0 deploy helpers:`)
  console.log(`  -> Canonical CREATE2 deployer: ${extendedConstants.CANONICAL_CREATE2_DEPLOYER}`)
  console.log(`  -> Factory salt (hex):         ${Buffer.from(extendedConstants.FACTORY_SALT).toString('hex')}`)
  console.log(`  -> EntryPoint v0.7 address:    ${extendedConstants.ENTRY_POINT_V07_ADDRESS}`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
