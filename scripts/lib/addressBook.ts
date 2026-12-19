import { existsSync, readFileSync, writeFileSync } from 'fs'

// Address book persisted to the repo (published with the package). Shared by the test setup and
// the production deploy script so both write the same entry format.
export const ADDRESS_BOOK_FILES = ['contractsAddressDeployed.json', 'contractsAddressDeployedHistory.json']
const localNetworks = new Set(['default', 'hardhat', 'localhost', 'anvil', 'anvil9999'])
// `*Fork` networks are in-process simulations of a live chain: their deployed
// addresses do not exist on chain and must never reach the committed address book.
export const isLocalNetworkName = (netName: string) => localNetworks.has(netName) || netName.endsWith('Fork')

export const readAddressBook = (file: string): any[] => {
  if (!existsSync(file)) return []
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

export const writeAddressBook = (file: string, entries: any[]) => {
  writeFileSync(file, JSON.stringify(entries, null, 2) + '\n')
}

export const saveContract = async (
  contractName: string,
  contractAddress: string,
  netName: string,
  deployerAddress: string,
  chainId: number,
  blockHash: string,
  blockNumber: number,
  _tag: any,
  extra: Record<string, any>,
) => {
  if (isLocalNetworkName(netName)) return
  const entry = {
    name: contractName,
    address: contractAddress,
    network: netName,
    deployer: deployerAddress,
    deploymentDate: new Date(),
    chainId,
    blockHash,
    blockNumber,
    tag: '',
    extra,
  }
  const fileEntries = readAddressBook(ADDRESS_BOOK_FILES[0]).filter(
    (e) => !(e.name === contractName && e.network === netName),
  )
  fileEntries.unshift(entry)
  writeAddressBook(ADDRESS_BOOK_FILES[0], fileEntries)
  const historyEntries = readAddressBook(ADDRESS_BOOK_FILES[1])
  historyEntries.push(entry)
  writeAddressBook(ADDRESS_BOOK_FILES[1], historyEntries)
}

export const retrieveContract = async (contractName: string, netName: string): Promise<string> => {
  const entries = readAddressBook(ADDRESS_BOOK_FILES[0])
  const match = entries.find((e) => e.name === contractName && e.network === netName)
  return match ? (match.address as string) : ''
}

// Idempotent variant for re-runnable deploys: if the current entry already records this address on
// this network it is left untouched (no rewrite, no extra history line); otherwise it is saved.
export const saveContractOnce = async (
  contractName: string,
  contractAddress: string,
  netName: string,
  ...rest: [string, number, string, number, any, Record<string, any>]
) => {
  if (isLocalNetworkName(netName)) return
  const current = await retrieveContract(contractName, netName)
  if (current.toLowerCase() === contractAddress.toLowerCase()) return
  await saveContract(contractName, contractAddress, netName, ...rest)
}
