// Deployer used for the 2023 deployments. It must never sign a mainnet deployment.
const RETIRED_DEPLOYER = '0x45C36f4D95ab36758a87F293aB998d6F5736eCcc'

// Env var holding the expected deployer address for each hardware-signed network.
export const HARDWARE_NETWORKS: Record<string, string> = {
  ethereum: 'DEPLOYER_ADDRESS_MAINNET',
  bnb: 'DEPLOYER_ADDRESS_BNB',
  polygon: 'DEPLOYER_ADDRESS_POLYGON',
}

/// For a hardware-signed network, checks that Frame is on the chain named on the command
/// line and that its selected account is the expected deployer, then returns that account.
/// Returns `undefined` for every other network.
export async function resolveHardwareSigner(connection: any, ethers: any): Promise<any | undefined> {
  const hardwareEnvVar = HARDWARE_NETWORKS[connection.networkName]
  if (!hardwareEnvVar) return undefined

  // Frame serves every network from one URL and signs with whichever account and
  // chain are selected in it, so check both against what the command line named.
  const expectedChainId = BigInt(connection.networkConfig.chainId)
  const actualChainId = (await ethers.provider.getNetwork()).chainId
  if (actualChainId !== expectedChainId)
    throw new Error(
      `Frame is on chain ${actualChainId} but --network ${connection.networkName} is chain ${expectedChainId}: select the right chain in Frame`,
    )
  const expectedDeployer = process.env[hardwareEnvVar]
  if (!expectedDeployer) throw new Error(`Set ${hardwareEnvVar} to the deployer address selected in Frame`)
  const [signer] = await ethers.getSigners()
  if (!signer) throw new Error('No account from the hardware signer: is Frame running with the device unlocked?')
  if (signer.address.toLowerCase() === RETIRED_DEPLOYER.toLowerCase())
    throw new Error(
      `Refusing to deploy on ${connection.networkName} with the retired 2023 deployer ${RETIRED_DEPLOYER}`,
    )
  if (signer.address.toLowerCase() !== expectedDeployer.toLowerCase())
    throw new Error(
      `Frame's selected account ${signer.address} is not ${hardwareEnvVar} (${expectedDeployer}): select the deployer account in Frame`,
    )
  console.log(
    `Deploying on ${connection.networkName} from hardware account ${signer.address}; confirm each tx on the device`,
  )
  return signer
}
