import { expect } from 'chai'
import hre, { network } from 'hardhat'

import Helper from './shared'

const { ethers } = await network.getOrCreate()

// EIP-1967 storage slots a transparent / UUPS proxy would use.
const EIP1967_IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const EIP1967_ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103'
const ZERO_WORD = ethers.ZeroHash

describe('MyMultiSig - Factory is immutable (no proxy)', function () {
  let owner01: any
  let factory: any

  before(async function () {
    ;[, owner01] = await Helper.setupProviderAndAccount()
  })

  beforeEach(async function () {
    const deployment = await Helper.setupContract(Helper.CONTRACT_FACTORY_NAME, [owner01.address], 1, true)
    factory = deployment.contract
  })

  it('has no initialize function in its ABI', async function () {
    const initializeSelector = ethers.id('initialize()').slice(0, 10)
    expect(factory.interface.getFunction('initialize')).to.equal(null)
    expect(factory.interface.getFunction(initializeSelector)).to.equal(null)
    const selectors = factory.interface.fragments
      .filter((fragment: any) => fragment.type === 'function')
      .map((fragment: any) => fragment.selector)
    expect(selectors).to.not.include(initializeSelector)
    const artifact = await hre.artifacts.readArtifact('MyMultiSigFactory')
    expect(artifact.abi.some((entry: any) => entry.name === 'initialize')).to.equal(false)
  })

  it('reverts when initialize() is called on the factory', async function () {
    const data = ethers.id('initialize()').slice(0, 10)
    await expect(owner01.sendTransaction({ to: factory.target, data, gasLimit: 1_000_000 })).to.be.rejected
  })

  it('holds the MyMultiSigFactory runtime code itself at the factory address', async function () {
    const artifact = await hre.artifacts.readArtifact('MyMultiSigFactory')
    const deployed = await ethers.provider.getCode(factory.target)
    // Same length as the compiled runtime code: no proxy wrapper. (The three
    // deployer immutables are patched into the code, so the bytes differ.)
    expect((deployed.length - 2) / 2).to.equal((artifact.deployedBytecode.length - 2) / 2)
    // A second factory built from the same constructor arguments has byte-identical code.
    const Factory = await ethers.getContractFactory('MyMultiSigFactory')
    const twin = await Factory.deploy(
      await factory.myMultiSigDeployer(),
      await factory.myMultiSigExtendedDeployer(),
      await factory.myMultiSigAdvancedDeployer(),
      { gasLimit: 15_000_000 },
    )
    await twin.waitForDeployment()
    expect(await ethers.provider.getCode(twin.target)).to.equal(deployed)
  })

  it('has zero EIP-1967 implementation and admin storage slots', async function () {
    expect(await ethers.provider.getStorage(factory.target, EIP1967_IMPLEMENTATION_SLOT)).to.equal(ZERO_WORD)
    expect(await ethers.provider.getStorage(factory.target, EIP1967_ADMIN_SLOT)).to.equal(ZERO_WORD)
  })

  it('returns the constructor arguments from the three deployer getters', async function () {
    const Factory = await ethers.getContractFactory('MyMultiSigFactory')
    const simple = ethers.Wallet.createRandom().address
    const extended = ethers.Wallet.createRandom().address
    const advanced = ethers.Wallet.createRandom().address
    const direct = await Factory.deploy(simple, extended, advanced, { gasLimit: 15_000_000 })
    await direct.waitForDeployment()
    expect(await direct.myMultiSigDeployer()).to.equal(simple)
    expect(await direct.myMultiSigExtendedDeployer()).to.equal(extended)
    expect(await direct.myMultiSigAdvancedDeployer()).to.equal(advanced)
  })

  it('the helper-deployed factory points at real deployer contracts', async function () {
    for (const getter of ['myMultiSigDeployer', 'myMultiSigExtendedDeployer', 'myMultiSigAdvancedDeployer']) {
      const deployer = await factory[getter]()
      expect(await ethers.provider.getCode(deployer)).to.not.equal('0x')
    }
  })
})
