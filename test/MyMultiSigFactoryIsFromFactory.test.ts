import { expect } from 'chai'
import { network } from 'hardhat'

import Helper from './shared'

const { ethers } = await network.getOrCreate()

// CreationType enum values
const SIMPLE = 0n
const EXTENDED = 1n
const ADVANCED = 2n

describe('MyMultiSig - Factory isFromFactory', function () {
  const SALT = ethers.id('mymultisig.app/is-from-factory-salt')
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

  const extendedArgs = (): [string, string[], number, boolean, string] => [
    Helper.CONTRACT_NAME,
    owners,
    1,
    Helper.DEFAULT_ALLOW_ONLY_OWNER,
    Helper.ENTRY_POINT_V07_ADDRESS,
  ]

  const creations: { name: string; kind: bigint; create: () => Promise<any> }[] = [
    {
      name: 'createMultiSig',
      kind: SIMPLE,
      create: () => factory.connect(owner01).createMultiSig(Helper.CONTRACT_NAME, owners, 1),
    },
    {
      name: 'createDeterministicMultiSig',
      kind: SIMPLE,
      create: () => factory.connect(owner01).createDeterministicMultiSig(Helper.CONTRACT_NAME, owners, 1, SALT),
    },
    {
      name: 'createMyMultiSigExtended',
      kind: EXTENDED,
      create: () => factory.connect(owner01).createMyMultiSigExtended(...extendedArgs()),
    },
    {
      name: 'createDeterministicMyMultiSigExtended',
      kind: EXTENDED,
      create: () => factory.connect(owner01).createDeterministicMyMultiSigExtended(...extendedArgs(), SALT),
    },
    {
      name: 'createMyMultiSigAdvanced',
      kind: ADVANCED,
      create: () => factory.connect(owner01).createMyMultiSigAdvanced(...extendedArgs()),
    },
    {
      name: 'createDeterministicMyMultiSigAdvanced',
      kind: ADVANCED,
      create: () => factory.connect(owner01).createDeterministicMyMultiSigAdvanced(...extendedArgs(), SALT),
    },
  ]

  it('isFromFactory is a view function', function () {
    expect(factory.interface.getFunction('isFromFactory').stateMutability).to.equal('view')
  })

  for (const { name, kind, create } of creations) {
    it(`isFromFactory is true for a wallet from ${name}`, async function () {
      const predicted = await factory.multiSigCount()
      expect(predicted).to.equal(0)
      await create()
      const wallet = await factory.multiSig(0)
      expect(await factory.isFromFactory(wallet)).to.equal(true)
      expect(await factory.creationTypeOf(wallet)).to.equal(kind)
    })
  }

  describe('addresses the factory never recorded', function () {
    let recorded: string

    beforeEach(async function () {
      // A non-empty registry, so a false answer is not just "nothing recorded yet".
      await creations[0].create()
      recorded = await factory.multiSig(0)
    })

    const expectUnknown = async (address: string) => {
      expect(address).to.not.equal(recorded)
      expect(await factory.isFromFactory(address)).to.equal(false)
      // creationTypeOf and isExtended keep returning SIMPLE / false for an unknown address.
      expect(await factory.creationTypeOf(address)).to.equal(SIMPLE)
      expect(await factory.isExtended(address)).to.equal(false)
    }

    it('the recorded wallet is still reported as from the factory', async function () {
      expect(await factory.isFromFactory(recorded)).to.equal(true)
    })

    it('random address', async function () {
      await expectUnknown(ethers.Wallet.createRandom().address)
    })

    it('zero address', async function () {
      await expectUnknown(ethers.ZeroAddress)
    })

    it('the factory itself', async function () {
      await expectUnknown(await factory.getAddress())
    })

    it('each deployer', async function () {
      await expectUnknown(await factory.myMultiSigDeployer())
      await expectUnknown(await factory.myMultiSigExtendedDeployer())
      await expectUnknown(await factory.myMultiSigAdvancedDeployer())
    })

    it('a wallet deployed by calling the simple deployer directly', async function () {
      const deployer: any = await ethers.getContractAt('MyMultiSigDeployer', await factory.myMultiSigDeployer())
      const wallet = await deployer.connect(owner01).deployMyMultiSig.staticCall(Helper.CONTRACT_NAME, owners, 1)
      await deployer.connect(owner01).deployMyMultiSig(Helper.CONTRACT_NAME, owners, 1)
      expect(await ethers.provider.getCode(wallet)).to.not.equal('0x')
      await expectUnknown(wallet)
      expect(await factory.multiSigCount()).to.equal(1)
    })

    it('a wallet deployed by calling the extended deployer directly', async function () {
      const deployer: any = await ethers.getContractAt(
        'MyMultiSigExtendedDeployer',
        await factory.myMultiSigExtendedDeployer(),
      )
      const wallet = await deployer.connect(owner01).deployMyMultiSigExtended.staticCall(...extendedArgs())
      await deployer.connect(owner01).deployMyMultiSigExtended(...extendedArgs())
      expect(await ethers.provider.getCode(wallet)).to.not.equal('0x')
      await expectUnknown(wallet)
      expect(await factory.multiSigCount()).to.equal(1)
    })

    it('a wallet deployed by calling the advanced deployer directly', async function () {
      const deployer: any = await ethers.getContractAt(
        'MyMultiSigAdvancedDeployer',
        await factory.myMultiSigAdvancedDeployer(),
      )
      const wallet = await deployer.connect(owner01).deployMyMultiSigAdvanced.staticCall(...extendedArgs())
      await deployer.connect(owner01).deployMyMultiSigAdvanced(...extendedArgs())
      expect(await ethers.provider.getCode(wallet)).to.not.equal('0x')
      await expectUnknown(wallet)
      expect(await factory.multiSigCount()).to.equal(1)
    })
  })
})
