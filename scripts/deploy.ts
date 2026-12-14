import { network } from 'hardhat'
import Helper from '../test/shared'
import extendedConstants from '../constants/extended'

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

// Deployer used for the 2023 deployments. It must never sign a mainnet deployment.
const RETIRED_DEPLOYER = '0x45C36f4D95ab36758a87F293aB998d6F5736eCcc'
const HARDWARE_NETWORKS = ['ethereum', 'bnb', 'polygon']

async function main() {
  if (HARDWARE_NETWORKS.includes(connection.networkName)) {
    const [signer] = await ethers.getSigners()
    if (!signer) throw new Error('No account from the hardware signer: is Frame running with the device unlocked?')
    if (signer.address.toLowerCase() === RETIRED_DEPLOYER.toLowerCase())
      throw new Error(
        `Refusing to deploy on ${connection.networkName} with the retired 2023 deployer ${RETIRED_DEPLOYER}`,
      )
    console.log(
      `Deploying on ${connection.networkName} from hardware account ${signer.address}; confirm each tx on the device`,
    )
  }

  ;[provider, owner01, owner02, owner03, user01, user02, user03] = await Helper.setupProviderAndAccount()

  console.log('Owners: ', owner01.address, owner02.address, owner03.address)

  const owners: string[] = [owner01.address, owner02.address, owner03.address]
  const ownerCount = owners.length
  deployment = await Helper.setupContract(
    Helper.CONTRACT_FACTORY_NAME,
    [owner01.address, owner02.address, owner03.address],
    2,
    true,
  )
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
