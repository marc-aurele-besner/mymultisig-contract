import { expect } from 'chai'
import { network } from 'hardhat'

import Helper from './shared'

const { ethers } = await network.getOrCreate()

describe('MyMultiSig - Factory create functions are non-payable', function () {
  const SALT = ethers.id('mymultisig.app/non-payable-salt')
  const ONE_WEI = 1n
  let owner01: any
  let factory: any
  let owners: string[]

  before(async function () {
    ;[, owner01] = await Helper.setupProviderAndAccount()
  })

  beforeEach(async function () {
    const deployment = await Helper.setupContract(Helper.CONTRACT_FACTORY_NAME, [owner01.address], 1, true)
    factory = deployment.contract
    owners = [owner01.address]
  })

  const balanceOfFactory = async () => ethers.provider.getBalance(factory.target)

  // One entry per create function: how to call it with a given value.
  const calls: { name: string; call: (value: bigint, salt?: string) => Promise<any> }[] = [
    {
      name: 'createMultiSig',
      call: (value) => factory.connect(owner01).createMultiSig(Helper.CONTRACT_NAME, owners, 1, { value }),
    },
    {
      name: 'createDeterministicMultiSig',
      call: (value, salt = SALT) =>
        factory.connect(owner01).createDeterministicMultiSig(Helper.CONTRACT_NAME, owners, 1, salt, { value }),
    },
    {
      name: 'createMyMultiSigExtended',
      call: (value) =>
        factory
          .connect(owner01)
          .createMyMultiSigExtended(
            Helper.CONTRACT_NAME,
            owners,
            1,
            Helper.DEFAULT_ALLOW_ONLY_OWNER,
            Helper.ENTRY_POINT_V07_ADDRESS,
            { value },
          ),
    },
    {
      name: 'createDeterministicMyMultiSigExtended',
      call: (value, salt = SALT) =>
        factory
          .connect(owner01)
          .createDeterministicMyMultiSigExtended(
            Helper.CONTRACT_NAME,
            owners,
            1,
            Helper.DEFAULT_ALLOW_ONLY_OWNER,
            Helper.ENTRY_POINT_V07_ADDRESS,
            salt,
            { value },
          ),
    },
    {
      name: 'createMyMultiSigAdvanced',
      call: (value) =>
        factory
          .connect(owner01)
          .createMyMultiSigAdvanced(
            Helper.CONTRACT_NAME,
            owners,
            1,
            Helper.DEFAULT_ALLOW_ONLY_OWNER,
            Helper.ENTRY_POINT_V07_ADDRESS,
            { value },
          ),
    },
    {
      name: 'createDeterministicMyMultiSigAdvanced',
      call: (value, salt = SALT) =>
        factory
          .connect(owner01)
          .createDeterministicMyMultiSigAdvanced(
            Helper.CONTRACT_NAME,
            owners,
            1,
            Helper.DEFAULT_ALLOW_ONLY_OWNER,
            Helper.ENTRY_POINT_V07_ADDRESS,
            salt,
            { value },
          ),
    },
  ]

  for (const { name, call } of calls) {
    it(`${name} is non-payable in the ABI`, function () {
      expect(factory.interface.getFunction(name).payable).to.equal(false)
      expect(factory.interface.getFunction(name).stateMutability).to.equal('nonpayable')
    })

    it(`${name} reverts when called with a non-zero value`, async function () {
      let reverted = false
      try {
        await call(ONE_WEI)
      } catch {
        reverted = true
      }
      expect(reverted, `${name} accepted ETH`).to.equal(true)
      expect(await factory.multiSigCount()).to.equal(0)
      expect(await balanceOfFactory()).to.equal(0)
    })

    it(`${name} still creates a wallet with zero value`, async function () {
      await call(0n)
      expect(await factory.multiSigCount()).to.equal(1)
      const wallet = await factory.multiSig(0)
      expect(await ethers.provider.getCode(wallet)).to.not.equal('0x')
      expect(await balanceOfFactory()).to.equal(0)
      expect(await ethers.provider.getBalance(wallet)).to.equal(0)
    })
  }

  it('reverts a plain ETH transfer to the factory', async function () {
    let reverted = false
    try {
      await owner01.sendTransaction({ to: factory.target, value: ONE_WEI })
    } catch {
      reverted = true
    }
    expect(reverted, 'plain transfer was accepted').to.equal(true)
    expect(await balanceOfFactory()).to.equal(0)
  })

  it('keeps the factory balance at zero after every kind of creation', async function () {
    let i = 0
    for (const { call } of calls) {
      await call(0n, ethers.id(`balance-salt-${i++}`))
    }
    expect(await factory.multiSigCount()).to.equal(calls.length)
    expect(await balanceOfFactory()).to.equal(0)
  })
})
