import { expect } from 'chai'

import constants from '../constants'
import Helper from './shared'

describe('MyMultiSig - version()', function () {
  it('is the same on the wallet, the extended wallet and the factory', async function () {
    const [, owner01, owner02] = await Helper.setupProviderAndAccount()
    const owners = [owner01.address, owner02.address]

    const { contract: wallet } = await Helper.setupContract(constants.CONTRACT_NAME, owners, 2)
    const { contract: extended } = await Helper.setupContract(constants.CONTRACT_NAME, owners, 2, false, true)
    const { contract: factory } = await Helper.setupContract(constants.CONTRACT_FACTORY_NAME, owners, 2, true)

    for (const contract of [wallet, extended, factory])
      expect(await contract.version()).to.equal(constants.CONTRACT_VERSION)

    // The wallets use version() as the version of their EIP-712 domain.
    for (const contract of [wallet, extended])
      expect((await contract.eip712Domain()).version).to.equal(constants.CONTRACT_VERSION)
  })
})
