import { concat, getAddress, hexlify, keccak256, toUtf8Bytes } from 'ethers'
import extendedConstants from '../../constants/extended'

/// Runtime code of Arachnid's deterministic deployment proxy
/// (https://github.com/Arachnid/deterministic-deployment-proxy) at
/// `CANONICAL_CREATE2_DEPLOYER`. Only used to place the proxy on a simulated
/// network that does not have it; live chains already host it.
export const CREATE2_PROXY_RUNTIME_CODE =
  '0x7f' + 'ff'.repeat(31) + 'e03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3'

/// Code hash of the proxy on every live chain.
export const CREATE2_PROXY_CODE_HASH = '0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989'

/// The factory is deployed with `FACTORY_SALT` itself; each deployer gets its own salt,
/// `keccak256(FACTORY_SALT ++ contractName)`. Changing `FACTORY_SALT` moves all four addresses.
export const deploymentSalt = (contractName: string): string =>
  contractName === 'MyMultiSigFactory'
    ? hexlify(extendedConstants.FACTORY_SALT)
    : keccak256(concat([extendedConstants.FACTORY_SALT, toUtf8Bytes(contractName)]))

/// Address the proxy deploys `initCode` to for `salt`.
export const predictCreate2Address = (salt: string, initCode: string): string =>
  getAddress(
    '0x' +
      keccak256(concat(['0xff', extendedConstants.CANONICAL_CREATE2_DEPLOYER, salt, keccak256(initCode)])).slice(26),
  )

/// Calldata that makes the proxy deploy `initCode` with `salt`: the 32-byte salt followed by the init code.
export const proxyCalldata = (salt: string, initCode: string): string => concat([salt, initCode])
