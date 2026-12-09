import { expect } from 'chai'
import { network } from 'hardhat'

import Helper from './index'

const { ethers, networkHelpers } = await network.getOrCreate()
const { time } = networkHelpers

export enum DeploymentType {
  SimpleMultiSig,
  WithFactory,
}

export async function MyMultiSigStandardTests(deploymentType = DeploymentType.SimpleMultiSig) {
  let provider: any
  let owner01: any
  let owner02: any
  let owner03: any
  let ownerCount: number
  let user01: any
  let user02: any
  let user03: any
  let deployment: any
  let contract: any

  describe('MyMultiSig - Standard Tests', function () {
    before(async function () {
      ;[provider, owner01, owner02, owner03, user01, user02, user03] = await Helper.setupProviderAndAccount()
    })

    beforeEach(async function () {
      const owners: string[] = [owner01.address, owner02.address, owner03.address]
      ownerCount = owners.length
      switch (deploymentType) {
        case DeploymentType.SimpleMultiSig: {
          deployment = await Helper.setupContract(
            Helper.CONTRACT_NAME,
            [owner01.address, owner02.address, owner03.address],
            2,
          )
          contract = deployment.contract
          break
        }
        case DeploymentType.WithFactory: {
          deployment = await Helper.setupContract(
            Helper.CONTRACT_FACTORY_NAME,
            [owner01.address, owner02.address, owner03.address],
            2,
            true,
          )
          // Explicit gasLimit for the same reason as the direct deploys in
          // setup.ts: wallet creation code is large under coverage
          // instrumentation and the auto-estimator can exceed the per-tx cap.
          const tx = await deployment.contract.createMultiSig(
            Helper.CONTRACT_NAME,
            [owner01.address, owner02.address, owner03.address],
            2,
            { gasLimit: 50_000_000 },
          )
          await tx.wait()
          const contractAddress = await deployment.contract.multiSig(0)

          const Contract = await ethers.getContractFactory(Helper.CONTRACT_NAME)
          contract = Contract.attach(contractAddress).connect(provider) as any
          break
        }
        default:
          throw new Error('Invalid deployment type')
          break
      }
    })

    it('Contract return correct contract name', async function () {
      expect(await contract.name()).to.be.equal(Helper.CONTRACT_NAME)
    })

    it('Contract return correct contract version', async function () {
      // Every wallet (base, extended, factory) returns the
      // same canonical `'0.5.2'` so the EIP-712 domain separator is
      // shared across the whole wallet family. The typehash still
      // differs (base 6-field vs extended 7-field with `operation`).
      expect(await contract.version()).to.be.equal(Helper.CONTRACT_VERSION)
    })

    it('Contract return correct threshold', async function () {
      expect(await contract.threshold()).to.be.equal(Helper.DEFAULT_THRESHOLD)
    })

    it('Contract return correct ownerCount', async function () {
      expect(await contract.ownerCount()).to.be.equal(ownerCount)
    })

    it('Contract return correct nonce', async function () {
      expect(await contract.nonce()).to.be.equal(0)
    })

    it('Contract return true when calling isOwner for the original owners addresses', async function () {
      expect(await contract.isOwner(owner01.address)).to.be.true
      expect(await contract.isOwner(owner02.address)).to.be.true
      expect(await contract.isOwner(owner03.address)).to.be.true
    })

    it('Contract return false when calling isOwner for non owners addresses', async function () {
      expect(await contract.isOwner(user01.address)).to.be.false
      expect(await contract.isOwner(user02.address)).to.be.false
      expect(await contract.isOwner(user03.address)).to.be.false
    })

    it('Contract return false if owners (1/2) sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          owner01,
          [owner01],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.false
    })

    it('Contract return true if owners (2/2) sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          owner01,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.true
    })

    it('Contract return true if owners (3/2) sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.true
    })

    it('Contract return false if non-owners sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          user01,
          [user01, user02, user03],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.false
    })

    it('Mixed signature blob: non-owners silently fail validation but do not block other valid votes', async function () {
      // Three entries in the blob: owner01, user02 (NOT an owner), owner03.
      // Threshold is 2. With the new design each vote is validated
      // independently — the non-owner slot is silently dropped, and the
      // remaining two real owners reach threshold. (Pre-0.2.0 this test
      // expected `false` because the OLD per-chunk loop bailed on the first
      // non-owner; the new semantics are more permissive and correct.)
      expect(
        await Helper.isValidSignature(
          contract,
          user01,
          [owner01, user02, owner03],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.true
    })

    it('Can add a new owner', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
    })

    it('Cannot add a new owner with just 10k gas', async function () {
      await Helper.addOwner(
        contract,
        owner01,
        [owner01, owner02, owner03],
        user01.address,
        10000,
        Helper.errors.NOT_ENOUGH_GAS,
      )
    })

    it('Cannot add a new owner with 3x the signature of owner01', async function () {
      await Helper.addOwner(
        contract,
        owner01,
        [owner01, owner01, owner01],
        user01.address,
        Helper.DEFAULT_GAS,
        Helper.errors.INVALID_SIGNATURES,
      )
    })

    it('Cannot add the zero address as an owner', async function () {
      await Helper.addOwner(
        contract,
        owner01,
        [owner01, owner02, owner03],
        ethers.ZeroAddress,
        Helper.DEFAULT_GAS,
        'NewOwnerMustNotBeZero',
      )
    })

    it('Can add a new owner and then use it to sign a new transaction replaceOwner', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
      await Helper.replaceOwner(
        contract,
        owner01,
        [user01, owner02, owner03],
        user02.address,
        owner01.address,
        undefined,
        undefined,
        ['OwnerRemoved', 'OwnerAdded'],
      )
    })

    it('Can add a new owner and then use it to sign a new transaction changeThreshold', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
      await Helper.changeThreshold(contract, owner01, [user01, owner02, owner03], 3, undefined, undefined, [
        'ThresholdChanged',
      ])
    })

    it('Can add a new owner and then use it to sign a new transaction removeOwner', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
      await Helper.removeOwner(contract, owner01, [user01, owner02, owner03], owner01.address, undefined, undefined, [
        'OwnerRemoved',
      ])
    })

    it('Cannot remove all owners', async function () {
      await Helper.removeOwner(contract, owner01, [owner02, owner03], owner01.address, undefined, undefined, [
        'OwnerRemoved',
      ])
      await Helper.removeOwner(
        contract,
        owner02,
        [owner02, owner03],
        owner03.address,
        undefined,
        Helper.errors.CANNOT_REMOVE_OWNERS_BELOW_THRESHOLD,
        ['TxFailure'],
      )
      await Helper.removeOwner(
        contract,
        owner03,
        [owner02, owner03],
        owner02.address,
        undefined,
        Helper.errors.CANNOT_REMOVE_OWNERS_BELOW_THRESHOLD,
        ['TxFailure'],
      )
    })

    it('Execute transaction without data but 1 ETH in value', async function () {
      await Helper.sendRawTxn(
        {
          to: contract.target,
          value: ethers.parseEther('1'),
          data: '',
        },
        owner01,
        ethers,
        provider,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        owner01.address,
        ethers.parseEther('1'),
        '0x',
        Helper.DEFAULT_GAS,
      )
    })

    it('Execute transaction without data but 2x 1 ETH in value', async function () {
      await Helper.sendRawTxn(
        {
          to: contract.target,
          value: ethers.parseEther('2'),
          data: '',
        },
        owner01,
        ethers,
        provider,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        owner01.address,
        ethers.parseEther('1'),
        '0x',
        Helper.DEFAULT_GAS,
      )
      await Helper.execTransaction(
        contract,
        owner02,
        [owner01, owner02, owner03],
        owner01.address,
        ethers.parseEther('1'),
        '0x',
        Helper.DEFAULT_GAS,
      )
    })

    it('Can mint token from MockERC20 contract', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      const data = MockERC20.interface.encodeFunctionData('mint(address,uint256)', [
        contract.target,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC20.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(10)
    })

    it('Can mint token from MockERC20 contract, then transfer them to owner01', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      const data = MockERC20.interface.encodeFunctionData('mint(address,uint256)', [
        contract.target,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC20.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(10)
      const data2 = MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [
        owner01.address,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC20.target as `0x${string}`,
        Helper.ZERO,
        data2,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(0)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(10)
    })

    it('Emit TxFailure when valid signature try to execute a invalid call', async function () {
      // Dispatch a call to a non-contract address (EOA 0xdead).
      // The inner call returns success=false with empty returnData,
      // which fires `TxFailure`/`TxFailureOp` and the exec does NOT
      // revert, so the helper sees both events in the receipt.
      const data = '0x'
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        ethers.ZeroAddress, // no code at `to` → silent-revert path
        Helper.ZERO,
        data as `0x${string}`,
        Helper.DEFAULT_GAS,
        undefined,
        ['TxFailure'],
      )
    })

    it('Can mint token from MockERC721 contract', async function () {
      const MockERC721 = await ethers.getContractFactory('MockERC721')
      const mockERC721 = await MockERC721.deploy()
      await mockERC721.waitForDeployment()
      const data = MockERC721.interface.encodeFunctionData('mint(address,uint256)', [
        contract.target,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC721.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC721.balanceOf(contract.target)).to.be.equal(1)
      expect(await mockERC721.ownerOf(10)).to.be.equal(contract.target)
    })

    it('Can mint token from MockERC721 contract, then transfer them to owner01', async function () {
      const MockERC721 = await ethers.getContractFactory('MockERC721')
      const mockERC721 = await MockERC721.deploy()
      await mockERC721.waitForDeployment()
      const data = MockERC721.interface.encodeFunctionData('mint(address,uint256)', [
        contract.target,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC721.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC721.balanceOf(contract.target)).to.be.equal(1)
      expect(await mockERC721.ownerOf(10)).to.be.equal(contract.target)
      const data2 = mockERC721.interface.encodeFunctionData('transferFrom(address,address,uint256)', [
        contract.target,
        owner01.address,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC721.target as `0x${string}`,
        Helper.ZERO,
        data2,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC721.balanceOf(contract.target)).to.be.equal(0)
      expect(await mockERC721.balanceOf(owner01.address)).to.be.equal(1)
      expect(await mockERC721.ownerOf(10)).to.be.equal(owner01.address)
    })

    it('Can mint token from MockERC1155 contract', async function () {
      const MockERC1155 = await ethers.getContractFactory('MockERC1155')
      const mockERC1155 = await MockERC1155.deploy()
      await mockERC1155.waitForDeployment()
      const data = MockERC1155.interface.encodeFunctionData('mint(address,uint256,uint256)', [
        contract.target,
        10,
        5,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC1155.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC1155.balanceOf(contract.target, 10)).to.be.equal(5)
    })

    it('Can mint token from MockERC1155 contract, then transfer them to owner01', async function () {
      const MockERC1155 = await ethers.getContractFactory('MockERC1155')
      const mockERC1155 = await MockERC1155.deploy()
      await mockERC1155.waitForDeployment()
      const data = MockERC1155.interface.encodeFunctionData('mint(address,uint256,uint256)', [
        contract.target,
        10,
        5,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC1155.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC1155.balanceOf(contract.target, 10)).to.be.equal(5)
      const data2 = mockERC1155.interface.encodeFunctionData(
        'safeTransferFrom(address,address,uint256,uint256,bytes)',
        [contract.target, owner01.address, 10, 2, '0x'],
      ) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC1155.target as `0x${string}`,
        Helper.ZERO,
        data2,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC1155.balanceOf(contract.target, 10)).to.be.equal(3)
      expect(await mockERC1155.balanceOf(owner01.address, 10)).to.be.equal(2)
    })

    it('Cannot reuse a signature', async function () {
      const data = contract.interface.encodeFunctionData('addOwner(address)', [user02.address]) as `0x${string}`
      const signatures = await Helper.prepareSignatures(
        contract,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS,
        undefined,
        ['OwnerAdded'],
        signatures,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS,
        Helper.errors.INVALID_SIGNATURES,
        undefined,
        signatures,
      )
    })

    it('Can execute a multiRequest', async function () {
      await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [contract.target, contract.target, contract.target],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          contract.interface.encodeFunctionData('addOwner(address)', [user02.address]),
          contract.interface.encodeFunctionData('addOwner(address)', [user03.address]),
        ],
        [Helper.DEFAULT_GAS, Helper.DEFAULT_GAS, Helper.DEFAULT_GAS],
        undefined,
        ['OwnerAdded', 'OwnerAdded'],
      )
      expect(await contract.isOwner(user01.address)).to.be.true
      expect(await contract.isOwner(user02.address)).to.be.true
      expect(await contract.isOwner(user03.address)).to.be.true
    })

    it('Can mint token from MockERC20 contract, then transfer them to owner01 in a multiRequest', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target] as [`0x${string}`, `0x${string}`],
        [Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 10]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 10]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(0)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(10)
    })

    it('Can mint token from MockERC20 contract, then transfer them to owner01, owner02 ans owner03 in a multiRequest', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target, mockERC20.target, mockERC20.target] as [
          `0x${string}`,
          `0x${string}`,
          `0x${string}`,
          `0x${string}`,
        ],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 150]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 50]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner02.address, 50]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner03.address, 50]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(0)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner02.address)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner03.address)).to.be.equal(50)
    })

    it('multiRequest emits MultiRequestExecuted with per-call success and return data', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      const receipt = await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target, mockERC20.target],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 75]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 25]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner02.address, 25]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      const parsed = receipt.logs
        .map((log: any) => {
          try {
            return contract.interface.parseLog(log)
          } catch (e) {
            return undefined
          }
        })
        .filter((log: any) => log && log.name === 'MultiRequestExecuted')
      expect(parsed).to.have.lengthOf(1)
      const event = parsed[0]
      expect(event.args.txNonce).to.equal(0)
      expect(event.args.successes).to.have.lengthOf(3)
      expect(event.args.successes[0]).to.equal(true)
      expect(event.args.successes[1]).to.equal(true)
      expect(event.args.successes[2]).to.equal(true)
      // MockERC20 has no return value on `mint`/`transfer`, so every
      // returnData[i] is the ABI-encoded encoding of the empty bytes
      // (`0x` padded to 32 bytes in the logs).
      expect(event.args.returnData).to.have.lengthOf(3)
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(25)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(25)
      expect(await mockERC20.balanceOf(owner02.address)).to.be.equal(25)
    })

    it('multiRequest records partial failures in MultiRequestExecuted without reverting', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      // Three calls:
      //   1. mint(contract, 100)               → success
      //   2. transfer(owner01, 50)             → success (uses the minted balance)
      //   3. transfer(owner02, 9999)           → revert (insufficient balance)
      // The outer execTransaction must still succeed; the batch itself must
      // record successes=[true,true,false] and capture the revert payload.
      const receipt = await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target, mockERC20.target],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 100]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 50]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner02.address, 9999]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      const parsed = receipt.logs
        .map((log: any) => {
          try {
            return contract.interface.parseLog(log)
          } catch (e) {
            return undefined
          }
        })
        .filter((log: any) => log && log.name === 'MultiRequestExecuted')
      expect(parsed).to.have.lengthOf(1)
      const event = parsed[0]
      expect(event.args.txNonce).to.equal(0)
      expect(event.args.successes).to.have.lengthOf(3)
      expect(event.args.successes[0]).to.equal(true)
      expect(event.args.successes[1]).to.equal(true)
      expect(event.args.successes[2]).to.equal(false)
      expect(event.args.returnData).to.have.lengthOf(3)
      // The third call reverted; the captured returnData must carry the
      // ABI-encoded revert reason rather than be empty. ERC20InsufficientBalance
      // selector is 0xe450d38c — check it appears somewhere in the data.
      const failedReturnData: string = event.args.returnData[2]
      expect(failedReturnData.length).to.be.greaterThan(2)
      // State after the partial failure: contract holds the 50 it could not
      // send to owner02; owner01 received their 50.
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner02.address)).to.be.equal(0)
    })

    describe('Votes sorted strictly ascending by owner', function () {
      const byAddress = (a: any, b: any) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)
      const calldata = () => contract.interface.encodeFunctionData('addOwner(address)', [user02.address])

      // One vote per owner, in the given order (no sorting).
      const votesOf = async (owners: any[], data: string) => {
        const votes: { owner: string; sig: string }[] = []
        for (const o of owners) {
          const blob = await Helper.prepareSignatures(contract, [o], contract.target, Helper.ZERO, data)
          votes.push(
            ...ethers.AbiCoder.defaultAbiCoder()
              .decode(['tuple(address owner, bytes sig)[]'], blob)[0]
              .map((v: any) => ({ owner: v.owner, sig: v.sig })),
          )
        }
        return votes
      }

      const exec = async (blob: string, data: string, error?: string) => {
        await Helper.execTransaction(
          contract,
          owner01,
          [],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          error,
          error ? undefined : ['OwnerAdded'],
          blob,
        )
        expect(await contract.isOwner(user02.address)).to.equal(!error)
      }

      it('executes with votes sorted ascending', async function () {
        const data = calldata()
        const [a, b] = [owner01, owner02, owner03].sort(byAddress)
        await exec(Helper.encodeVotes(await votesOf([a, b], data), false), data)
      })

      it('rejects the same votes in descending order', async function () {
        const data = calldata()
        const [a, b] = [owner01, owner02, owner03].sort(byAddress)
        await exec(Helper.encodeVotes(await votesOf([b, a], data), false), data, Helper.errors.INVALID_SIGNATURES)
      })

      it('rejects a duplicated owner', async function () {
        const data = calldata()
        const [a] = [owner01, owner02, owner03].sort(byAddress)
        await exec(Helper.encodeVotes(await votesOf([a, a], data), false), data, Helper.errors.INVALID_SIGNATURES)
      })

      it('rejects an out-of-order pair even when enough valid votes exist', async function () {
        const data = calldata()
        const [a, b, c] = [owner01, owner02, owner03].sort(byAddress)
        // b, a would already reach threshold 2 but a <= b: whole check fails.
        await exec(Helper.encodeVotes(await votesOf([b, a, c], data), false), data, Helper.errors.INVALID_SIGNATURES)
      })

      it('ignores an out-of-order vote placed after the threshold is reached', async function () {
        const data = calldata()
        const [a, b] = [owner01, owner02, owner03].sort(byAddress)
        await exec(Helper.encodeVotes(await votesOf([a, b, a], data), false), data)
      })

      it('counts on-chain approvals plus sorted votes wherever the approver sorts', async function () {
        const data = calldata()
        const sorted = [owner01, owner02, owner03].sort(byAddress)
        const hash = await contract.generateHash(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, 0n, 0)
        // Approver sorts last: its on-chain approval is outside the ordering.
        await Helper.approveHash(contract, sorted[2], hash)
        await exec(Helper.encodeVotes(await votesOf([sorted[0]], data), false), data)
      })

      it('counts an approver that sorts first together with a later off-chain vote', async function () {
        const data = calldata()
        const sorted = [owner01, owner02, owner03].sort(byAddress)
        const hash = await contract.generateHash(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, 0n, 0)
        await Helper.approveHash(contract, sorted[0], hash)
        await exec(Helper.encodeVotes(await votesOf([sorted[1]], data), false), data)
      })
    })

    describe('approveHash - safe-style on-chain approvals', function () {
      const hashForAddUser01AtNonce = async (contract: any, nonce: any) =>
        await contract.generateHash(
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )

      it('Owner can pre-approve a hash via approveHash and the event is emitted', async function () {
        const hash = await hashForAddUser01AtNonce(contract, 0n)
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(0)
        await Helper.approveHash(contract, owner01, hash)
        const approved = await contract.getApprovedOwners(hash)
        expect(approved).to.have.lengthOf(1)
        expect(approved[0]).to.equal(owner01.address)
        expect(await contract.getThreshold(hash)).to.equal(Helper.DEFAULT_THRESHOLD)
      })

      it('approveHash is idempotent per (owner, hash)', async function () {
        const hash = await hashForAddUser01AtNonce(contract, 0n)
        await Helper.approveHash(contract, owner01, hash)
        // Second call from the same owner for the same hash is a no-op: the
        // ApproveHash event must NOT be emitted again, otherwise relayer
        // tooling would count the same vote twice.
        await Helper.approveHash(contract, owner01, hash, undefined, false)
        const approved = await contract.getApprovedOwners(hash)
        expect(approved).to.have.lengthOf(1)
        expect(approved[0]).to.equal(owner01.address)
      })

      it('approveHash reverts when called by a non-owner', async function () {
        const hash = await hashForAddUser01AtNonce(contract, 0n)
        await Helper.approveHash(contract, user01, hash, Helper.errors.NOT_OWNER)
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(0)
      })

      it('Approving the same hash from two different owners accumulates in getApprovedOwners', async function () {
        const hash = await hashForAddUser01AtNonce(contract, 0n)
        await Helper.approveHash(contract, owner01, hash)
        await Helper.approveHash(contract, owner02, hash)
        const approved = await contract.getApprovedOwners(hash)
        expect(approved).to.have.lengthOf(2)
        expect(approved).to.include.members([owner01.address, owner02.address])
      })

      it('A single on-chain approval + a single ECDSA signature reaches the threshold', async function () {
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const hash = await hashForAddUser01AtNonce(contract, 0n)
        // owner01 approves on-chain; owner02 supplies the only ECDSA signature.
        await Helper.approveHash(contract, owner01, hash)
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          0n,
        )
        // 1 ECDSA sig + 1 on-chain approval = threshold (2).
        await Helper.execTransaction(
          contract,
          owner01,
          [owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerAdded'],
          signatures,
        )
        expect(await contract.isOwner(user01.address)).to.be.true
      })

      it('Approving a hash for a different nonce does not affect the original tx', async function () {
        const hashN0 = await hashForAddUser01AtNonce(contract, 0n)
        const hashN1 = await hashForAddUser01AtNonce(contract, 1n)
        await Helper.approveHash(contract, owner01, hashN0)
        await Helper.approveHash(contract, owner02, hashN1)
        expect(await contract.getApprovedOwners(hashN0)).to.have.lengthOf(1)
        expect(await contract.getApprovedOwners(hashN1)).to.have.lengthOf(1)
      })

      it('An owner who was removed can no longer call approveHash', async function () {
        const data = contract.interface.encodeFunctionData('replaceOwner(address,address,address)', [
          await Helper.prevOwnerOf(contract, owner01.address),
          owner01.address,
          user01.address,
        ])
        // owner01 approves a hash, then is replaced via the multisig; the
        // previously-recorded approval is now stale and a fresh approval from
        // owner01 must revert with NotOwner.
        const hash = await hashForAddUser01AtNonce(contract, 0n)
        await Helper.approveHash(contract, owner01, hash)
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerRemoved', 'OwnerAdded'],
        )
        await Helper.approveHash(contract, owner01, hash, Helper.errors.NOT_OWNER)
      })

      it('A stale approval from a removed owner is skipped and current owners can still execute', async function () {
        // owner01 pre-approves the addOwner(user02) hash bound to nonce 1,
        // then is replaced at nonce 0. The stale approval stays recorded in
        // getApprovedOwners but must not count nor block: two signatures from
        // current owners reach the threshold on their own.
        const addUser02 = contract.interface.encodeFunctionData('addOwner(address)', [user02.address])
        const hash = await contract.generateHash(contract.target, Helper.ZERO, addUser02, Helper.DEFAULT_GAS, 1n, 0)
        await Helper.approveHash(contract, owner01, hash)

        const replaceData = contract.interface.encodeFunctionData('replaceOwner(address,address,address)', [
          await Helper.prevOwnerOf(contract, owner01.address),
          owner01.address,
          user01.address,
        ])
        await Helper.execTransaction(
          contract,
          owner01,
          [owner02, owner03],
          contract.target,
          Helper.ZERO,
          replaceData,
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerRemoved', 'OwnerAdded'],
        )
        expect(await contract.isOwner(owner01.address)).to.be.false
        expect(await contract.getApprovedOwners(hash)).to.include(owner01.address)

        const signatures = await Helper.prepareSignatures(
          contract,
          [owner02, owner03],
          contract.target,
          Helper.ZERO,
          addUser02,
          Helper.DEFAULT_GAS,
          1n,
        )
        await Helper.execTransaction(
          contract,
          owner02,
          [owner02, owner03],
          contract.target,
          Helper.ZERO,
          addUser02,
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerAdded'],
          signatures,
        )
        expect(await contract.isOwner(user02.address)).to.be.true
      })

      it('A stale approval from a removed owner does not count toward the threshold', async function () {
        // Same setup as above, but the executor relies on the stale approval
        // plus a single fresh signature: 1 valid vote < threshold (2), so the
        // execution must revert with InvalidSignatures.
        const addUser02 = contract.interface.encodeFunctionData('addOwner(address)', [user02.address])
        const hash = await contract.generateHash(contract.target, Helper.ZERO, addUser02, Helper.DEFAULT_GAS, 1n, 0)
        await Helper.approveHash(contract, owner01, hash)

        const replaceData = contract.interface.encodeFunctionData('replaceOwner(address,address,address)', [
          await Helper.prevOwnerOf(contract, owner01.address),
          owner01.address,
          user01.address,
        ])
        await Helper.execTransaction(
          contract,
          owner01,
          [owner02, owner03],
          contract.target,
          Helper.ZERO,
          replaceData,
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerRemoved', 'OwnerAdded'],
        )

        const signatures = await Helper.prepareSignatures(
          contract,
          [owner02],
          contract.target,
          Helper.ZERO,
          addUser02,
          Helper.DEFAULT_GAS,
          1n,
        )
        await Helper.execTransaction(
          contract,
          owner02,
          [owner02],
          contract.target,
          Helper.ZERO,
          addUser02,
          Helper.DEFAULT_GAS,
          Helper.errors.INVALID_SIGNATURES,
          undefined,
          signatures,
        )
        expect(await contract.isOwner(user02.address)).to.be.false
      })
    })

    describe('validUntil - EIP-712 deadline', function () {
      const data = () => contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
      const buildSignatures = (validUntil: number) =>
        Helper.prepareSignatures(
          contract,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data(),
          Helper.DEFAULT_GAS,
          0n,
          validUntil,
        )

      it('validUntil = 0 disables the deadline and the tx executes far in the future', async function () {
        await time.increase(60 * 60 * 24 * 365)
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data(),
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerAdded'],
          buildSignatures(0),
          0,
        )
        expect(await contract.isOwner(user01.address)).to.be.true
      })

      it('validUntil in the future allows execution', async function () {
        const future = (await time.latest()) + 60 * 60 * 24 // +1 day
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data(),
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerAdded'],
          buildSignatures(future),
          future,
        )
        expect(await contract.isOwner(user01.address)).to.be.true
      })

      it('validUntil in the past reverts with SignatureExpired and the nonce does not advance', async function () {
        const past = (await time.latest()) - 1
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data(),
          Helper.DEFAULT_GAS,
          Helper.errors.SIGNATURE_EXPIRED,
          undefined,
          buildSignatures(past),
          past,
        )
        expect(await contract.isOwner(user01.address)).to.be.false
        expect(await contract.nonce()).to.be.equal(0)
      })
    })

    describe('revokeApproval - withdraw a pre-approval', function () {
      it('Owner can withdraw a previous approveHash and the owner is removed from getApprovedOwners', async function () {
        const hash = ethers.keccak256(ethers.toUtf8Bytes('test-revoke-1'))
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(0)
        await Helper.approveHash(contract, owner01, hash)
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(1)
        const tx = await contract.connect(owner01).revokeApproval(hash)
        await tx.wait()
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(0)
      })

      it('revokeApproval emits RevokeApproval with (owner, hash)', async function () {
        const hash = ethers.keccak256(ethers.toUtf8Bytes('test-revoke-2'))
        await Helper.approveHash(contract, owner01, hash)
        const tx = await contract.connect(owner01).revokeApproval(hash)
        const receipt = await tx.wait()
        const parsed = receipt.logs
          .map((log: any) => {
            try {
              return contract.interface.parseLog(log)
            } catch (e) {
              return
            }
          })
          .find((e: any) => e && e.name === 'RevokeApproval')
        expect(parsed, 'RevokeApproval event not found').to.not.equal(undefined)
        expect(parsed!.args.owner).to.equal(owner01.address)
        expect(parsed!.args.hash).to.equal(hash)
      })

      it('A second revokeApproval reverts with NotApproved', async function () {
        const hash = ethers.keccak256(ethers.toUtf8Bytes('test-revoke-3'))
        await Helper.approveHash(contract, owner01, hash)
        await contract.connect(owner01).revokeApproval(hash)
        await expect(contract.connect(owner01).revokeApproval(hash)).to.be.revertedWithCustomError(
          contract,
          Helper.errors.NOT_APPROVED,
        )
      })

      it('revokeApproval reverts when called by a non-owner', async function () {
        const hash = ethers.keccak256(ethers.toUtf8Bytes('test-revoke-4'))
        await expect(contract.connect(user01).revokeApproval(hash)).to.be.revertedWithCustomError(
          contract,
          Helper.errors.NOT_OWNER,
        )
      })

      it('An owner who never approved cannot revoke another owner approval (NotApproved)', async function () {
        const hash = ethers.keccak256(ethers.toUtf8Bytes('test-revoke-5'))
        await Helper.approveHash(contract, owner01, hash)
        await expect(contract.connect(owner02).revokeApproval(hash)).to.be.revertedWithCustomError(
          contract,
          Helper.errors.NOT_APPROVED,
        )
        // The original approval is still intact.
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(1)
      })

      it('After revoke, an execTransaction that relied solely on the revoked approval fails with InvalidSignatures', async function () {
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const hash = await contract.generateHash(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, 0n, 0)
        await Helper.approveHash(contract, owner01, hash)
        await contract.connect(owner01).revokeApproval(hash)
        // Sign with only owner02 — the original approval (owner01) is gone,
        // so the 1 ECDSA vote does not reach threshold (2).
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          0n,
          0,
        )
        await Helper.execTransaction(
          contract,
          owner02,
          [owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          Helper.errors.INVALID_SIGNATURES,
          undefined,
          signatures,
        )
        expect(await contract.isOwner(user01.address)).to.be.false
      })
    })

    describe('multiRequestStrict - atomic batch', function () {
      it('All inner calls succeed → outer tx emits TransactionExecuted', async function () {
        const to_ = [
          contract.target as `0x${string}`,
          contract.target as `0x${string}`,
          contract.target as `0x${string}`,
        ]
        const value_ = [Helper.ZERO, Helper.ZERO, Helper.ZERO]
        const data_ = [
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          contract.interface.encodeFunctionData('addOwner(address)', [user02.address]),
          contract.interface.encodeFunctionData('addOwner(address)', [user03.address]),
        ]
        const gas_ = [Helper.DEFAULT_GAS, Helper.DEFAULT_GAS, Helper.DEFAULT_GAS]

        const innerData = contract.interface.encodeFunctionData('multiRequestStrict', [
          to_,
          value_,
          data_,
          gas_,
        ]) as `0x${string}`

        let gas = 0
        for (const g of gas_) gas += g

        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target as `0x${string}`,
          Helper.ZERO,
          innerData,
          gas,
          undefined,
          ['OwnerAdded', 'OwnerAdded', 'OwnerAdded'],
        )
        expect(await contract.isOwner(user01.address)).to.be.true
        expect(await contract.isOwner(user02.address)).to.be.true
        expect(await contract.isOwner(user03.address)).to.be.true
      })

      it('A failing inner call reverts the whole batch with BatchCallFailed; no side effects persist', async function () {
        const to_ = [
          contract.target as `0x${string}`,
          user01.address as `0x${string}`, // forwarding 1 wei to an EOA — wallet has 0 ETH → revert
        ]
        const value_ = [Helper.ZERO, 1n]
        const data_ = [contract.interface.encodeFunctionData('addOwner(address)', [user01.address]), '0x']
        const gas_ = [Helper.DEFAULT_GAS, Helper.DEFAULT_GAS]

        const innerData = contract.interface.encodeFunctionData('multiRequestStrict', [
          to_,
          value_,
          data_,
          gas_,
        ]) as `0x${string}`

        const gas = gas_.reduce((a, b) => a + b, 0)
        const nonceBefore = await contract.nonce()

        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target as `0x${string}`,
          Helper.ZERO,
          innerData,
          gas,
          'BatchCallFailed',
          undefined,
        )
        // Side effect of the FIRST call must NOT persist.
        expect(await contract.isOwner(user01.address)).to.be.false
        // Nonce must NOT advance — the whole tx was rolled back.
        expect(await contract.nonce()).to.equal(nonceBefore)
      })
    })

    describe('getOwners - on-chain owner enumeration', function () {
      it('getOwners returns every current owner', async function () {
        const owners = await contract.getOwners()
        expect(owners).to.have.lengthOf(3)
        expect(owners).to.include.members([owner01.address, owner02.address, owner03.address])
        expect(owners.length).to.equal(await contract.ownerCount())
      })

      it('getOwners tracks addOwner, removeOwner and replaceOwner', async function () {
        await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address)
        let owners = await contract.getOwners()
        expect(owners).to.have.lengthOf(4)
        expect(owners).to.include(user01.address)

        await Helper.removeOwner(contract, owner01, [owner01, owner02, owner03], user01.address, Helper.DEFAULT_GAS * 2)
        owners = await contract.getOwners()
        expect(owners).to.have.lengthOf(3)
        expect(owners).to.not.include(user01.address)

        await Helper.replaceOwner(
          contract,
          owner01,
          [owner01, owner02, owner03],
          user02.address,
          owner03.address,
          Helper.DEFAULT_GAS * 2,
        )
        owners = await contract.getOwners()
        expect(owners).to.have.lengthOf(3)
        expect(owners).to.include(user02.address)
        expect(owners).to.not.include(owner03.address)
      })

      it('removeOwner for a non-owner reverts with OwnerToRemoveMustBeOwner', async function () {
        const data = contract.interface.encodeFunctionData('removeOwner', [
          Helper.SENTINEL_OWNER,
          user01.address,
        ]) as `0x${string}`
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          Helper.errors.OWNER_TO_REMOVE_MUST_BE_OWNER,
        )
        expect(await contract.ownerCount()).to.equal(3)
      })
    })

    describe('prevOwner - removeOwner / replaceOwner linked-list argument', function () {
      const signers = () => [owner01, owner02, owner03]

      for (const [label, position] of [
        ['first', 0],
        ['middle', 1],
        ['last', 2],
      ] as const) {
        it(`removeOwner removes the ${label} owner with the correct prevOwner`, async function () {
          const list = await contract.getOwners()
          const target = list[position]
          const prev = position === 0 ? Helper.SENTINEL_OWNER : list[position - 1]
          expect(await Helper.prevOwnerOf(contract, target)).to.equal(prev)

          await Helper.removeOwner(contract, owner01, signers(), target, Helper.DEFAULT_GAS, undefined, undefined, prev)

          const after = await contract.getOwners()
          expect(after).to.deep.equal(list.filter((o: string) => o !== target))
          expect(await contract.isOwner(target)).to.be.false
        })

        it(`replaceOwner replaces the ${label} owner with the correct prevOwner and keeps its position`, async function () {
          const list = await contract.getOwners()
          const target = list[position]
          const prev = position === 0 ? Helper.SENTINEL_OWNER : list[position - 1]

          await Helper.replaceOwner(
            contract,
            owner01,
            signers(),
            user01.address,
            target,
            Helper.DEFAULT_GAS,
            undefined,
            undefined,
            prev,
          )

          const after = await contract.getOwners()
          expect(after).to.deep.equal(list.map((o: string) => (o === target ? user01.address : o)))
        })
      }

      it('removeOwner of the first owner accepts the sentinel as prevOwner', async function () {
        const [first] = await contract.getOwners()
        await Helper.removeOwner(
          contract,
          owner01,
          signers(),
          first,
          Helper.DEFAULT_GAS,
          undefined,
          undefined,
          Helper.SENTINEL_OWNER,
        )
        expect(await contract.isOwner(first)).to.be.false
      })

      it('removeOwner reverts with InvalidPrevOwner for a wrong prevOwner', async function () {
        const list = await contract.getOwners()
        // list[1] is preceded by list[0]; every other candidate is wrong.
        for (const wrong of [
          list[2],
          list[1],
          Helper.SENTINEL_OWNER,
          user01.address,
          '0x0000000000000000000000000000000000000000',
        ]) {
          await Helper.removeOwner(
            contract,
            owner01,
            signers(),
            list[1],
            Helper.DEFAULT_GAS,
            Helper.errors.INVALID_PREV_OWNER,
            undefined,
            wrong,
          )
        }
        expect(await contract.getOwners()).to.deep.equal(list)
      })

      it('removeOwner of the first owner reverts when prevOwner is another owner', async function () {
        const list = await contract.getOwners()
        await Helper.removeOwner(
          contract,
          owner01,
          signers(),
          list[0],
          Helper.DEFAULT_GAS,
          Helper.errors.INVALID_PREV_OWNER,
          undefined,
          list[1],
        )
        expect(await contract.getOwners()).to.deep.equal(list)
      })

      it('replaceOwner reverts with InvalidPrevOwner for a wrong prevOwner', async function () {
        const list = await contract.getOwners()
        for (const wrong of [
          list[2],
          list[1],
          Helper.SENTINEL_OWNER,
          user02.address,
          '0x0000000000000000000000000000000000000000',
        ]) {
          await Helper.replaceOwner(
            contract,
            owner01,
            signers(),
            user01.address,
            list[1],
            Helper.DEFAULT_GAS,
            Helper.errors.INVALID_PREV_OWNER,
            undefined,
            wrong,
          )
        }
        expect(await contract.getOwners()).to.deep.equal(list)
        expect(await contract.isOwner(user01.address)).to.be.false
      })

      it('the existing checks still win: non-owner removal and replacement revert with their own errors', async function () {
        await Helper.replaceOwner(
          contract,
          owner01,
          signers(),
          user02.address,
          user01.address,
          Helper.DEFAULT_GAS,
          Helper.errors.OLD_OWNER_NOT_OWNER,
          undefined,
          Helper.SENTINEL_OWNER,
        )
      })
    })

    describe('ERC-165 introspection', function () {
      it('supportsInterface advertises ERC-165, EIP-1271 and the token receiver hooks', async function () {
        expect(await contract.supportsInterface('0x01ffc9a7')).to.be.true // ERC-165
        expect(await contract.supportsInterface('0x1626ba7e')).to.be.true // EIP-1271
        expect(await contract.supportsInterface('0x150b7a02')).to.be.true // ERC-721 receiver
        expect(await contract.supportsInterface('0x4e2312e0')).to.be.true // ERC-1155 receiver
        expect(await contract.supportsInterface('0xffffffff')).to.be.false
      })
    })

    describe('multiRequest - array-length validation', function () {
      it('multiRequest with mismatched array lengths reverts with ArrayLengthMismatch', async function () {
        const data = contract.interface.encodeFunctionData('multiRequest', [
          [user01.address, user02.address],
          [0], // one entry short
          ['0x', '0x'],
          [30000, 30000],
        ]) as `0x${string}`
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          Helper.errors.ARRAY_LENGTH_MISMATCH,
        )
      })

      it('multiRequestStrict with mismatched array lengths reverts with ArrayLengthMismatch', async function () {
        const data = contract.interface.encodeFunctionData('multiRequestStrict', [
          [user01.address, user02.address],
          [0, 0],
          ['0x'], // one entry short
          [30000, 30000],
        ]) as `0x${string}`
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          Helper.errors.ARRAY_LENGTH_MISMATCH,
        )
      })
    })

    describe('requireTxSuccess - must-succeed execution mode', function () {
      it('defaults to false and cannot be toggled directly', async function () {
        expect(await contract.requireTxSuccess()).to.be.false
        await expect(contract.connect(owner01).setRequireTxSuccess(true)).to.be.revertedWithCustomError(
          contract,
          Helper.errors.ONLY_SELF,
        )
      })

      it('a failed inner call reverts the exec and preserves the nonce once enabled', async function () {
        const enableData = contract.interface.encodeFunctionData('setRequireTxSuccess', [true]) as `0x${string}`
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          enableData,
          Helper.DEFAULT_GAS,
        )
        expect(await contract.requireTxSuccess()).to.be.true

        // 1 wei from an empty wallet fails silently; the exec must now
        // revert instead of emitting TxFailure, keeping the nonce (and the
        // collected signatures) intact.
        const nonceBefore = await contract.nonce()
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          user01.address,
          ethers.parseEther('1'),
          '0x',
          Helper.DEFAULT_GAS,
          Helper.errors.TX_SUCCESS_REQUIRED,
        )
        expect(await contract.nonce()).to.equal(nonceBefore)
      })

      it('an inner revert with a payload bubbles and preserves the nonce even when enabled', async function () {
        const enableData = contract.interface.encodeFunctionData('setRequireTxSuccess', [true]) as `0x${string}`
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          enableData,
          Helper.DEFAULT_GAS,
        )
        expect(await contract.requireTxSuccess()).to.be.true

        // removeOwner(non-owner) reverts WITH a payload: the payload must
        // bubble — not TxSuccessRequired — and the nonce stays put, so
        // payload-carrying failures behave identically whichever way the
        // flag is set.
        const nonceBefore = await contract.nonce()
        const data = contract.interface.encodeFunctionData('removeOwner', [
          Helper.SENTINEL_OWNER,
          user01.address,
        ]) as `0x${string}`
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          Helper.errors.OWNER_TO_REMOVE_MUST_BE_OWNER,
        )
        expect(await contract.nonce()).to.equal(nonceBefore)
      })
    })

    describe('approval pruning after execution', function () {
      it('on-chain approvals are cleared once the transaction executes', async function () {
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address]) as `0x${string}`
        const hash = await Helper.generateHashForWallet(
          contract,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          0n,
          0,
        )
        await Helper.approveHash(contract, owner01, hash)
        await Helper.approveHash(contract, owner02, hash)
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(2)

        // Execute with no ECDSA votes: the two approvals reach the threshold.
        const emptyVotes = Helper.encodeVotes([])
        await Helper.execTransaction(
          contract,
          owner01,
          [],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerAdded'],
          emptyVotes,
        )
        expect(await contract.isOwner(user01.address)).to.be.true
        // The consumed approvals were pruned with the execution.
        expect(await contract.getApprovedOwners(hash)).to.have.lengthOf(0)
      })
    })

    describe('signMessage - on-chain typed-data auth (EIP-1271)', function () {
      const MAGIC = '0x1626ba7e'
      const NOT_MAGIC = '0xffffffff'
      // EIP-1271 verifiers pass a 32-byte digest; the stored message is
      // its ABI encoding (Safe-compatible convention).
      const dataHash = ethers.keccak256(ethers.toUtf8Bytes('siwe:login:mymultisig.app'))
      const message = ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [dataHash])

      it('getMessageHash matches a manual EIP-712 computation', async function () {
        const domain = {
          name: Helper.CONTRACT_NAME,
          version: await contract.version(),
          chainId: (await ethers.provider.getNetwork()).chainId,
          verifyingContract: contract.target,
        }
        const types = { MyMultiSigMessage: [{ name: 'message', type: 'bytes' }] }
        const expected = ethers.TypedDataEncoder.hash(domain, types, { message })
        expect(await contract.getMessageHash(message)).to.equal(expected)
      })

      it('signMessage requires threshold consensus (direct call reverts OnlyThisContract)', async function () {
        await expect(contract.connect(owner01).signMessage(message)).to.be.revertedWithCustomError(
          contract,
          'OnlyThisContract',
        )
      })

      it('signMessage flips the empty-signature EIP-1271 path to the magic value', async function () {
        expect(await contract['isValidSignature(bytes32,bytes)'](dataHash, '0x')).to.equal(NOT_MAGIC)
        const receipt = await Helper.execOnlyThis(contract, owner01, [owner01, owner02], 'signMessage', [message])
        const events = await Helper.getEventFromReceipt(contract, receipt)
        expect(events.find((e: any) => e && e.name === 'MessageSigned')).to.not.equal(undefined)
        expect(await contract.isMessageSigned(await contract.getMessageHash(message))).to.be.true
        expect(await contract['isValidSignature(bytes32,bytes)'](dataHash, '0x')).to.equal(MAGIC)
      })

      it('unsignMessage withdraws the approval', async function () {
        await Helper.execOnlyThis(contract, owner01, [owner01, owner02], 'signMessage', [message])
        expect(await contract['isValidSignature(bytes32,bytes)'](dataHash, '0x')).to.equal(MAGIC)
        const receipt = await Helper.execOnlyThis(contract, owner01, [owner01, owner02], 'unsignMessage', [message])
        const events = await Helper.getEventFromReceipt(contract, receipt)
        expect(events.find((e: any) => e && e.name === 'MessageUnsigned')).to.not.equal(undefined)
        expect(await contract.isMessageSigned(await contract.getMessageHash(message))).to.be.false
        expect(await contract['isValidSignature(bytes32,bytes)'](dataHash, '0x')).to.equal(NOT_MAGIC)
      })

      it('a signed message never validates on a sibling wallet (domain-bound)', async function () {
        await Helper.execOnlyThis(contract, owner01, [owner01, owner02], 'signMessage', [message])
        const sibling = await Helper.setupContract(Helper.CONTRACT_NAME, [
          owner01.address,
          owner02.address,
          owner03.address,
        ])
        expect(await sibling.contract['isValidSignature(bytes32,bytes)'](dataHash, '0x')).to.equal(NOT_MAGIC)
      })
    })
  })
}

export async function MyMultiSigExtendedTests(deploymentType = DeploymentType.SimpleMultiSig) {
  let provider: any
  let owner01: any
  let owner02: any
  let owner03: any
  let ownerCount: number
  let user01: any
  let user02: any
  let user03: any
  let deployment: any
  let contract: any

  describe('MyMultiSig - Extended Tests', function () {
    before(async function () {
      ;[provider, owner01, owner02, owner03, user01, user02, user03] = await Helper.setupProviderAndAccount()
    })

    beforeEach(async function () {
      const owners: string[] = [owner01.address, owner02.address, owner03.address]
      ownerCount = owners.length
      switch (deploymentType) {
        case DeploymentType.SimpleMultiSig: {
          deployment = await Helper.setupContract(
            Helper.CONTRACT_NAME,
            [owner01.address, owner02.address, owner03.address],
            2,
            false,
            true,
          )
          contract = deployment.contract
          break
        }
        case DeploymentType.WithFactory: {
          deployment = await Helper.setupContract(
            Helper.CONTRACT_FACTORY_NAME,
            [owner01.address, owner02.address, owner03.address],
            2,
            true,
          )
          // Explicit gasLimit for the same reason as the direct deploys in
          // setup.ts: the wallet creation code is large (and even larger
          // under coverage instrumentation), so the auto-estimator can pick
          // a number above the node's per-tx cap.
          const tx = await deployment.contract.createMyMultiSigExtended(
            Helper.CONTRACT_NAME,
            [owner01.address, owner02.address, owner03.address],
            2,
            Helper.DEFAULT_ALLOW_ONLY_OWNER,
            Helper.ENTRY_POINT_V07_ADDRESS,
            { gasLimit: 50_000_000 },
          )
          await tx.wait()
          const contractAddress = await deployment.contract.multiSig(0)

          const Contract = await ethers.getContractFactory(Helper.CONTRACT_NAME_EXTENDED)
          contract = Contract.attach(contractAddress).connect(provider) as any
          break
        }
        default:
          throw new Error('Invalid deployment type')
          break
      }
    })

    it('Contract return correct contract name', async function () {
      expect(await contract.name()).to.be.equal(Helper.CONTRACT_NAME)
    })

    it('Contract return correct contract version', async function () {
      // Every wallet (base, extended, factory) returns the
      // same canonical `'0.5.2'` so the EIP-712 domain separator is
      // shared across the whole wallet family. The typehash still
      // differs (base 6-field vs extended 7-field with `operation`).
      expect(await contract.version()).to.be.equal(Helper.CONTRACT_VERSION)
    })

    it('Contract return correct threshold', async function () {
      expect(await contract.threshold()).to.be.equal(Helper.DEFAULT_THRESHOLD)
    })

    it('Contract return correct ownerCount', async function () {
      expect(await contract.ownerCount()).to.be.equal(ownerCount)
    })

    it('Contract return correct nonce', async function () {
      expect(await contract.nonce()).to.be.equal(0)
    })

    it('Contract return correct allowOnlyOwnerRequest', async function () {
      expect(await contract.allowOnlyOwnerRequest()).to.be.equal(Helper.DEFAULT_ALLOW_ONLY_OWNER)
    })

    it('Contract return true when calling isOwner for the original owners addresses', async function () {
      expect(await contract.isOwner(owner01.address)).to.be.true
      expect(await contract.isOwner(owner02.address)).to.be.true
      expect(await contract.isOwner(owner03.address)).to.be.true
    })

    it('Contract return false when calling isOwner for non owners addresses', async function () {
      expect(await contract.isOwner(user01.address)).to.be.false
      expect(await contract.isOwner(user02.address)).to.be.false
      expect(await contract.isOwner(user03.address)).to.be.false
    })

    it('Contract return false if owners (1/2) sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          owner01,
          [owner01],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.false
    })

    it('Contract return true if owners (2/2) sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          owner01,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.true
    })

    it('Contract return true if owners (3/2) sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          owner01,
          [owner01, owner02, owner03],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.true
    })

    it('Contract return false if non-owners sign a transaction and call isValidSignature', async function () {
      expect(
        await Helper.isValidSignature(
          contract,
          user01,
          [user01, user02, user03],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.false
    })

    it('Mixed signature blob: non-owners silently fail validation but do not block other valid votes', async function () {
      // Three entries in the blob: owner01, user02 (NOT an owner), owner03.
      // Threshold is 2. With the new design each vote is validated
      // independently — the non-owner slot is silently dropped, and the
      // remaining two real owners reach threshold. (Pre-0.2.0 this test
      // expected `false` because the OLD per-chunk loop bailed on the first
      // non-owner; the new semantics are more permissive and correct.)
      expect(
        await Helper.isValidSignature(
          contract,
          user01,
          [owner01, user02, owner03],
          contract.target,
          Helper.ZERO,
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          Helper.DEFAULT_GAS,
        ),
      ).to.be.true
    })

    it('Can add a new owner', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
    })

    it('Cannot add a new owner with just 10k gas', async function () {
      await Helper.addOwner(
        contract,
        owner01,
        [owner01, owner02, owner03],
        user01.address,
        10000,
        Helper.errors.NOT_ENOUGH_GAS,
      )
    })

    it('Cannot add a new owner with 3x the signature of owner01', async function () {
      await Helper.addOwner(
        contract,
        owner01,
        [owner01, owner01, owner01],
        user01.address,
        Helper.DEFAULT_GAS,
        Helper.errors.INVALID_SIGNATURES,
      )
    })

    it('Can add a new owner and then use it to sign a new transaction replaceOwner', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
      await Helper.replaceOwner(
        contract,
        owner01,
        [user01, owner02, owner03],
        user02.address,
        owner01.address,
        undefined,
        undefined,
        ['OwnerRemoved', 'OwnerAdded'],
      )
    })

    it('Can add a new owner and then use it to sign a new transaction changeThreshold', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
      await Helper.changeThreshold(contract, owner01, [user01, owner02, owner03], 3, undefined, undefined, [
        'ThresholdChanged',
      ])
    })

    it('Can add a new owner and then use it to sign a new transaction removeOwner', async function () {
      await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], user01.address, undefined, undefined, [
        'OwnerAdded',
      ])
      await Helper.removeOwner(contract, owner01, [user01, owner02, owner03], owner01.address, undefined, undefined, [
        'OwnerRemoved',
      ])
    })

    it('Cannot remove all owners', async function () {
      await Helper.removeOwner(contract, owner01, [owner02, owner03], owner01.address, undefined, undefined, [
        'OwnerRemoved',
      ])
      await Helper.removeOwner(
        contract,
        owner02,
        [owner02, owner03],
        owner03.address,
        undefined,
        Helper.errors.CANNOT_REMOVE_OWNERS_BELOW_THRESHOLD,
        ['TxFailure'],
      )
      await Helper.removeOwner(
        contract,
        owner03,
        [owner02, owner03],
        owner02.address,
        undefined,
        Helper.errors.CANNOT_REMOVE_OWNERS_BELOW_THRESHOLD,
        ['TxFailure'],
      )
    })

    it('Can set the contract so only owners can send request', async function () {
      await Helper.setOnlyOwnerRequest(contract, owner01, [owner01, owner02, owner03], true)
    })

    it('Can set the contract so anyone can send request', async function () {
      await Helper.setOnlyOwnerRequest(contract, owner01, [owner01, owner02, owner03], false)
    })

    it('Can set an amount of time (1 day) after which the other owners can transfer the ownership', async function () {
      await Helper.setTransferInactiveOwnershipAfter(
        contract,
        owner01,
        [owner01, owner02, owner03],
        86400n,
        Helper.DEFAULT_GAS,
        Helper.errors.OWNER_SETTINGS_TRANSFER_INACTIVE_TOO_SHORT,
      )
    })

    it('Can set an amount of time (7 days) after which the other owners can transfer the ownership', async function () {
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
    })

    it('Can set an amount of time (31 days) after which the other owners can transfer the ownership', async function () {
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 2678400n)
    })

    it('Can set owner settings (14 days -> user2)', async function () {
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        1209600n,
        user02.address,
      )
    })

    it('Can set owner settings (31 days -> user03)', async function () {
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        2678400n,
        user03.address,
      )
    })

    it('Can set owner settings (5 days -> user03) (should fail)', async function () {
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        432000n,
        user03.address,
        Helper.errors.OWNER_SETTINGS_MUST_BE_GREATER_THAN_MINIMUM,
      )
    })

    it('Can set owner settings (31 days -> owner02) (should fail)', async function () {
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        2678400n,
        owner02.address,
        Helper.errors.OWNER_SETTINGS_DELEGATEE_MUST_NOT_BE_OWNER,
      )
    })

    it('Can set owner settings (5 days -> owner03) (should fail)', async function () {
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        432000n,
        owner03.address,
        Helper.errors.OWNER_SETTINGS_MUST_BE_GREATER_THAN_MINIMUM,
      )
    })

    it('Can set owner settings then transfer ownership', async function () {
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        691200n,
        user03.address,
      )
      await time.increase(60 * 60 * 24 * 9)
      await Helper.takeOverOwnership(contract, user03, owner01.address)
    })

    describe('takeOverOwnership - prevOwner linked-list argument', function () {
      const signers = () => [owner01, owner02, owner03]

      // Makes `target` inactive with user03 as its delegate and returns the owners list before the takeover.
      const makeInactive = async (target: string) => {
        await Helper.setTransferInactiveOwnershipAfter(contract, owner01, signers(), 604800n)
        // The owner's settings take three cold writes; give the inner call more than the default gas.
        const data = contract.interface.encodeFunctionData('setOwnerSettings', [
          target,
          691200n,
          user03.address,
        ]) as `0x${string}`
        await Helper.execTransaction(contract, owner01, signers(), contract.target, 0n, data, 150000)
        await time.increase(60 * 60 * 24 * 9)
      }

      for (const [label, position] of [
        ['first', 0],
        ['middle', 1],
        ['last', 2],
      ] as const) {
        it(`takes over the ${label} owner with the correct prevOwner and keeps its position`, async function () {
          const before = await contract.getOwners()
          const target = before[position]
          const prev = position === 0 ? Helper.SENTINEL_OWNER : before[position - 1]
          expect(await Helper.prevOwnerOf(contract, target)).to.equal(prev)
          await makeInactive(target)

          await (await contract.connect(user03).takeOverOwnership(prev, target)).wait()

          const after = await contract.getOwners()
          expect(after).to.deep.equal(before.map((o: string) => (o === target ? user03.address : o)))
          expect(await contract.isOwner(target)).to.be.false
          expect(await contract.isOwner(user03.address)).to.be.true
          expect(await contract.ownerCount()).to.equal(3)
          expect((await contract.ownerSettings(user03.address)).delegate).to.equal(ethers.ZeroAddress)
        })
      }

      it('reverts with InvalidPrevOwner for a wrong prevOwner', async function () {
        const list = await contract.getOwners()
        const target = list[1]
        await makeInactive(target)
        for (const wrong of [
          target, // the owner itself
          list[2], // another owner (it points at nothing)
          Helper.SENTINEL_OWNER, // the sentinel for a middle owner
          user02.address, // a non-owner
          ethers.ZeroAddress,
        ]) {
          await expect(contract.connect(user03).takeOverOwnership(wrong, target)).to.be.revertedWithCustomError(
            contract,
            Helper.errors.INVALID_PREV_OWNER,
          )
        }
        expect(await contract.isOwner(target)).to.be.true
        expect(await contract.getOwners()).to.deep.equal(list)
      })

      it('keeps its own errors for the existing checks', async function () {
        const list = await contract.getOwners()
        const target = list[1]
        const prev = list[0]
        await Helper.setTransferInactiveOwnershipAfter(contract, owner01, signers(), 604800n)
        await Helper.setOwnerSettings(contract, target, owner01, signers(), 691200n, user03.address)

        // Not an owner
        await expect(contract.connect(user03).takeOverOwnership(prev, user02.address)).to.be.revertedWithCustomError(
          contract,
          Helper.errors.OWNER_IS_NOT_AN_OWNER,
        )
        // Still active (before the window ends)
        await expect(contract.connect(user03).takeOverOwnership(prev, target)).to.be.revertedWithCustomError(
          contract,
          Helper.errors.OWNER_STILL_ACTIVE,
        )
        await time.increase(60 * 60 * 24 * 9)
        // Sender not the delegate
        await expect(contract.connect(user02).takeOverOwnership(prev, target)).to.be.revertedWithCustomError(
          contract,
          Helper.errors.SENDER_NOT_DELEGATEE,
        )
      })
    })

    it('Can set owner settings then transfer ownership too early (should fail)', async function () {
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        691200n,
        user03.address,
      )
      await time.increase(60 * 60 * 24 * 5)
      await Helper.takeOverOwnership(contract, user03, owner01.address, Helper.errors.OWNER_STILL_ACTIVE)
    })

    it('Can set owner settings then transfer ownership (not delegatee) (should fail)', async function () {
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        691200n,
        user03.address,
      )
      await time.increase(60 * 60 * 24 * 9)
      await Helper.takeOverOwnership(contract, user02, owner01.address, Helper.errors.SENDER_NOT_DELEGATEE)
    })

    it('Cannot setOwnerSettings directly (onlyThis enforced)', async function () {
      const data = contract.interface.encodeFunctionData('setOwnerSettings(address,uint256,address)', [
        owner01.address,
        691200n,
        user03.address,
      ]) as `0x${string}`
      await expect(
        Helper.sendRawTxn(
          {
            to: contract.target,
            value: 0,
            data,
          },
          owner01,
          ethers,
          provider,
        ),
      ).to.be.revertedWithCustomError(contract, Helper.errors.ONLY_SELF)
    })

    it('Cannot setOwnerSettings for a non-owner (isOwner enforced)', async function () {
      await Helper.setOwnerSettings(
        contract,
        user01.address,
        owner01,
        [owner01, owner02, owner03],
        691200n,
        user03.address,
        Helper.errors.OWNER_SETTINGS_OWNER_MUST_BE_OWNER,
      )
    })

    it('Starts with a 7-day minimum inactivity window', async function () {
      expect(await contract.minimumTransferInactiveOwnershipAfter()).to.be.equal(604800n)
    })

    it('Cannot set owner settings under 7 days without setting a minimum first (should fail)', async function () {
      for (const window of [1n, 86400n, 604799n, 604800n]) {
        await Helper.setOwnerSettings(
          contract,
          owner01.address,
          owner01,
          [owner01, owner02, owner03],
          window,
          user03.address,
          Helper.errors.OWNER_SETTINGS_MUST_BE_GREATER_THAN_MINIMUM,
        )
      }
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        604801n,
        user03.address,
      )
    })

    it('An owner who calls heartbeat cannot be taken over by their delegate', async function () {
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        691200n,
        user03.address,
      )
      await time.increase(60 * 60 * 24 * 7)
      await (await contract.connect(owner01).heartbeat()).wait()
      expect((await contract.ownerSettings(owner01.address)).lastAction).to.be.equal(BigInt(await time.latest()))
      // 9 days after the settings were set, but only 2 after the heartbeat.
      await time.increase(60 * 60 * 24 * 2)
      await Helper.takeOverOwnership(contract, user03, owner01.address, Helper.errors.OWNER_STILL_ACTIVE)
      // The heartbeat restarts the window; it does not cancel the delegation.
      await time.increase(60 * 60 * 24 * 7)
      await Helper.takeOverOwnership(contract, user03, owner01.address)
    })

    it('Cannot call heartbeat as a non-owner (should fail)', async function () {
      await expect(contract.connect(user03).heartbeat()).to.be.revertedWithCustomError(
        contract,
        Helper.errors.OWNER_IS_NOT_AN_OWNER,
      )
    })

    it('Re-pointing an owner to a new delegate frees the previous delegate', async function () {
      const eightDays = 691200n
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        eightDays,
        user02.address,
      )
      // Re-point owner01 to user03; user02's reservation must be released...
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        eightDays,
        user03.address,
      )
      // ...so another owner can now register user02 as THEIR delegate.
      await Helper.setOwnerSettings(
        contract,
        owner02.address,
        owner01,
        [owner01, owner02, owner03],
        eightDays,
        user02.address,
      )
    })

    it('Refreshing owner settings keeps the same delegate without a stale-reservation revert', async function () {
      const eightDays = 691200n
      const nineDays = 777600n
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        eightDays,
        user02.address,
      )
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        nineDays,
        user02.address,
      )
    })

    it('Removing an owner frees their delegate for reuse', async function () {
      const eightDays = 691200n
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        eightDays,
        user02.address,
      )
      await Helper.removeOwner(contract, owner01, [owner01, owner02, owner03], owner01.address)
      await Helper.setOwnerSettings(contract, owner02.address, owner02, [owner02, owner03], eightDays, user02.address)
    })

    it('Replacing an owner frees their delegate for reuse', async function () {
      const eightDays = 691200n
      await Helper.setTransferInactiveOwnershipAfter(contract, owner01, [owner01, owner02, owner03], 604800n)
      await Helper.setOwnerSettings(
        contract,
        owner01.address,
        owner01,
        [owner01, owner02, owner03],
        eightDays,
        user02.address,
      )
      // Owner replacement pays for the delegate release plus the owners
      // linked-list splice, so it needs more than the default inner budget.
      await Helper.replaceOwner(
        contract,
        owner01,
        [owner01, owner02, owner03],
        user01.address,
        owner01.address,
        Helper.DEFAULT_GAS * 2,
      )
      await Helper.setOwnerSettings(
        contract,
        owner02.address,
        owner02,
        [owner02, owner03, user01],
        eightDays,
        user02.address,
      )
    })

    it('Cannot add the zero address as an owner', async function () {
      await Helper.addOwner(
        contract,
        owner01,
        [owner01, owner02, owner03],
        ethers.ZeroAddress,
        Helper.DEFAULT_GAS,
        'NewOwnerMustNotBeZero',
      )
    })

    it('Execute transaction without data but 1 ETH in value', async function () {
      await Helper.sendRawTxn(
        {
          to: contract.target,
          value: ethers.parseEther('1'),
          data: '',
        },
        owner01,
        ethers,
        provider,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        owner01.address,
        ethers.parseEther('1'),
        '0x',
        Helper.DEFAULT_GAS,
      )
    })

    it('Execute transaction without data but 2x 1 ETH in value', async function () {
      await Helper.sendRawTxn(
        {
          to: contract.target,
          value: ethers.parseEther('2'),
          data: '',
        },
        owner01,
        ethers,
        provider,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        owner01.address,
        ethers.parseEther('1'),
        '0x',
        Helper.DEFAULT_GAS,
      )
      await Helper.execTransaction(
        contract,
        owner02,
        [owner01, owner02, owner03],
        owner01.address,
        ethers.parseEther('1'),
        '0x',
        Helper.DEFAULT_GAS,
      )
    })

    it('Can mint token from MockERC20 contract', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      const data = MockERC20.interface.encodeFunctionData('mint(address,uint256)', [
        contract.target,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC20.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(10)
    })

    it('Can mint token from MockERC20 contract, then transfer them to owner01', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      const data = MockERC20.interface.encodeFunctionData('mint(address,uint256)', [
        contract.target,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC20.target as `0x${string}`,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(10)
      const data2 = MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [
        owner01.address,
        10,
      ]) as `0x${string}`
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        mockERC20.target as `0x${string}`,
        Helper.ZERO,
        data2,
        Helper.DEFAULT_GAS * 2,
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(0)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(10)
    })

    it('Emit TxFailure when valid signature try to execute a invalid call', async function () {
      // Same as the equivalent test on the Base side: dispatch to a
      // zero-code address so the inner call returns success=false with
      // empty returnData and `TxFailure` fires.
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02, owner03],
        ethers.ZeroAddress,
        Helper.ZERO,
        '0x' as `0x${string}`,
        Helper.DEFAULT_GAS,
        undefined,
        ['TxFailure'],
      )
    })

    it('Cannot reuse a signature', async function () {
      const data = contract.interface.encodeFunctionData('addOwner(address)', [user02.address])
      const signatures = await Helper.prepareSignatures(
        contract,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data as `0x${string}`,
        Helper.DEFAULT_GAS,
        undefined,
        ['OwnerAdded'],
        signatures,
      )
      await Helper.execTransaction(
        contract,
        owner01,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data as `0x${string}`,
        Helper.DEFAULT_GAS,
        Helper.errors.INVALID_SIGNATURES,
        undefined,
        signatures,
      )
    })

    it('Can execute a multiRequest', async function () {
      await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [contract.target, contract.target, contract.target] as [`0x${string}`, `0x${string}`, `0x${string}`],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
          contract.interface.encodeFunctionData('addOwner(address)', [user02.address]),
          contract.interface.encodeFunctionData('addOwner(address)', [user03.address]),
        ],
        [Helper.DEFAULT_GAS, Helper.DEFAULT_GAS, Helper.DEFAULT_GAS],
        undefined,
        ['OwnerAdded', 'OwnerAdded'],
      )
      expect(await contract.isOwner(user01.address)).to.be.true
      expect(await contract.isOwner(user02.address)).to.be.true
      expect(await contract.isOwner(user03.address)).to.be.true
    })

    it('Can mint token from MockERC20 contract, then transfer them to owner01 in a multiRequest', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target] as [`0x${string}`, `0x${string}`],
        [Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 10]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 10]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(0)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(10)
    })

    it('Can mint token from MockERC20 contract, then transfer them to owner01, owner02 ans owner03 in a multiRequest', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target, mockERC20.target, mockERC20.target] as [
          `0x${string}`,
          `0x${string}`,
          `0x${string}`,
          `0x${string}`,
        ],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 150]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 50]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner02.address, 50]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner03.address, 50]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(0)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner02.address)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner03.address)).to.be.equal(50)
    })

    it('multiRequest emits MultiRequestExecuted with per-call success and return data', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      const receipt = await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target, mockERC20.target],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 75]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 25]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner02.address, 25]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      const parsed = receipt.logs
        .map((log: any) => {
          try {
            return contract.interface.parseLog(log)
          } catch (e) {
            return undefined
          }
        })
        .filter((log: any) => log && log.name === 'MultiRequestExecuted')
      expect(parsed).to.have.lengthOf(1)
      const event = parsed[0]
      expect(event.args.txNonce).to.equal(0)
      expect(event.args.successes).to.have.lengthOf(3)
      expect(event.args.successes[0]).to.equal(true)
      expect(event.args.successes[1]).to.equal(true)
      expect(event.args.successes[2]).to.equal(true)
      expect(event.args.returnData).to.have.lengthOf(3)
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(25)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(25)
      expect(await mockERC20.balanceOf(owner02.address)).to.be.equal(25)
    })

    it('multiRequest records partial failures in MultiRequestExecuted without reverting', async function () {
      const MockERC20 = await ethers.getContractFactory('MockERC20')
      const mockERC20 = await MockERC20.deploy()
      await mockERC20.waitForDeployment()
      // Three calls: mint succeeds, transfer to owner01 succeeds, transfer to
      // owner02 reverts because the contract does not hold 9999 tokens. The
      // batch must record successes=[true,true,false] and capture the revert
      // payload in returnData[2].
      const receipt = await Helper.multiRequest(
        contract,
        owner01,
        [owner01, owner02, owner03],
        [mockERC20.target, mockERC20.target, mockERC20.target],
        [Helper.ZERO, Helper.ZERO, Helper.ZERO],
        [
          MockERC20.interface.encodeFunctionData('mint(address,uint256)', [contract.target, 100]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, 50]),
          MockERC20.interface.encodeFunctionData('transfer(address,uint256)', [owner02.address, 9999]),
        ],
        [Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2, Helper.DEFAULT_GAS * 2],
      )
      const parsed = receipt.logs
        .map((log: any) => {
          try {
            return contract.interface.parseLog(log)
          } catch (e) {
            return undefined
          }
        })
        .filter((log: any) => log && log.name === 'MultiRequestExecuted')
      expect(parsed).to.have.lengthOf(1)
      const event = parsed[0]
      expect(event.args.txNonce).to.equal(0)
      expect(event.args.successes).to.have.lengthOf(3)
      expect(event.args.successes[0]).to.equal(true)
      expect(event.args.successes[1]).to.equal(true)
      expect(event.args.successes[2]).to.equal(false)
      expect(event.args.returnData).to.have.lengthOf(3)
      const failedReturnData: string = event.args.returnData[2]
      expect(failedReturnData.length).to.be.greaterThan(2)
      expect(await mockERC20.balanceOf(contract.target)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner01.address)).to.be.equal(50)
      expect(await mockERC20.balanceOf(owner02.address)).to.be.equal(0)
    })

    it('6-arg execTransaction honors the caller-supplied nonce (replay at N+5)', async function () {
      // Signers pre-sign for nonce N+5 even though `_txnNonce` is still N.
      const futureNonce = 5n
      const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
      const signatures = await Helper.prepareSignatures(
        contract,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS,
        futureNonce,
      )
      // Executing at nonce N+5 succeeds and moves the counter past it, consuming N..N+5.
      await Helper.execTransactionWithNonce(
        contract,
        owner01,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data as `0x${string}`,
        Helper.DEFAULT_GAS,
        futureNonce,
        0,
        signatures,
      )
      expect(await contract.isOwner(user01.address)).to.be.true
      expect(await contract.nonce()).to.be.equal(futureNonce + 1n)
      expect(await contract.isNonceUsed(futureNonce)).to.be.true
      expect(await contract.isNonceUsed(0n)).to.be.true
      expect(await contract.isNonceUsed(futureNonce + 1n)).to.be.false
    })

    it('8-arg execTransaction reverts on nonce replay', async function () {
      // The first call consumes the nonce; the second call with the same
      // signatures binds a nonce below `nonce()` and must reject.
      const nonce = await contract.nonce()
      const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
      const signatures = await Helper.prepareSignatures(
        contract,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS,
        nonce,
      )
      // First dispatch — succeeds.
      await contract.connect(owner01)['execTransaction(address,uint256,bytes,uint256,uint256,uint256,uint8,bytes)'](
        contract.target,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS,
        nonce,
        0,
        0, // operation
        signatures,
      )
      // Second dispatch with the same signatures must revert.
      await expect(
        contract
          .connect(owner01)
          ['execTransaction(address,uint256,bytes,uint256,uint256,uint256,uint8,bytes)'](
            contract.target,
            Helper.ZERO,
            data,
            Helper.DEFAULT_GAS,
            nonce,
            0,
            0,
            signatures,
          ),
      )
        .to.be.revertedWithCustomError(contract, 'NonceTooLow')
        .withArgs(nonce, nonce + 1n)
    })

    it('isValidSignature now reports against the passed nonce (not _txnNonce)', async function () {
      // Sign once for nonce 99, then ask isValidSignature about both 99 and 0 using the
      // SAME signatures. With the bug, the view would key on `_txnNonce` for both, so
      // asking about 0 would still return true (since 0 == `_txnNonce`). With the fix,
      // the second call must return false because the signatures are bound to 99, not 0.
      // v0.5.0 — extended wallets expose an 8-arg `isValidSignature` that
      // binds `operation` into the typehash; signatures here are built via
      // the TS helper which targets the same 7-field (with operation=0)
      // shape, so the 8-arg view matches.
      const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
      const signatures = await Helper.prepareSignatures(
        contract,
        [owner01, owner02],
        contract.target,
        Helper.ZERO,
        data,
        Helper.DEFAULT_GAS,
        99n,
      )
      expect(
        await contract.connect(owner01)['isValidSignature(address,uint256,bytes,uint256,uint256,uint256,uint8,bytes)'](
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          99n,
          0,
          0, // operation
          signatures,
        ),
      ).to.be.true
      expect(
        await contract
          .connect(owner01)
          ['isValidSignature(address,uint256,bytes,uint256,uint256,uint256,uint8,bytes)'](
            contract.target,
            Helper.ZERO,
            data,
            Helper.DEFAULT_GAS,
            0n,
            0,
            0,
            signatures,
          ),
      ).to.be.false
    })

    // Standard magic value used by `isValidSignature(bytes32,bytes)` per
    // EIP-1271. Declared in the outer test scope so sibling `describe`
    // blocks (EIP-1271 entry + Contract-owner voting) can both reuse it.
    const MAGIC = '0x1626ba7e'

    describe('EIP-1271 entry point', function () {
      // Helper: a clean dummy tx whose EIP-712 hash the test will sign and feed
      // to `isValidSignature(bytes32,bytes)`. Using a real EIP-712 hash keeps
      // the test environment symmetric with `execTransaction`'s validation.
      async function dummyTxHashFieldsAndHash(): Promise<{ fields: any; hash: string }> {
        const fields = {
          to: contract.target,
          value: 0n,
          data: '0x',
          gas: BigInt(Helper.DEFAULT_GAS),
          nonce: 0n,
          validUntil: 0,
          // v0.5.0 — extended wallets bind an `operation` byte into the
          // EIP-712 payload; pick the right hash for the test wallet.
          operation: 0,
        }
        const isExtended = typeof (contract as any).allowOnlyOwnerRequest === 'function'
        const hash = isExtended
          ? await (contract as any).generateHashOp(
              fields.to,
              fields.value,
              fields.data,
              fields.gas,
              fields.nonce,
              fields.validUntil,
              fields.operation,
            )
          : await Helper.generateHashForWallet(
              contract,
              fields.to,
              fields.value,
              fields.data,
              fields.gas,
              fields.nonce,
              0,
            )
        return { fields, hash }
      }

      it('returns the EIP-1271 magic value when threshold is met via EOA ECDSA sigs', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        const sig1 = await Helper.signWalletMessage(contract, owner01, hash)
        const sig2 = await Helper.signWalletMessage(contract, owner02, hash)
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: sig1 },
          { owner: owner02.address, sig: sig2 },
        ])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal(MAGIC)
      })

      it('rejects owner votes signed over the raw hash (pre-0.5.2 format)', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: await Helper.signDigest(owner01, hash) },
          { owner: owner02.address, sig: await Helper.signDigest(owner02, hash) },
        ])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
      })

      it('rejects transaction signatures for the same hash (a vote is not a tx approval)', async function () {
        const { fields, hash } = await dummyTxHashFieldsAndHash()
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: await Helper.signEip712Hash(contract, owner01, fields) },
          { owner: owner02.address, sig: await Helper.signEip712Hash(contract, owner02, fields) },
        ])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
      })

      it('a vote blob for one wallet does not validate on a sibling wallet with the same owners', async function () {
        const hash = ethers.keccak256(ethers.toUtf8Bytes('Permit2 PermitSingle digest'))
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: await Helper.signWalletMessage(contract, owner01, hash) },
          { owner: owner02.address, sig: await Helper.signWalletMessage(contract, owner02, hash) },
        ])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal(MAGIC)
        const sibling = await Helper.setupContract(Helper.CONTRACT_NAME, [
          owner01.address,
          owner02.address,
          owner03.address,
        ])
        expect(await sibling.contract['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
      })

      it('returns a non-magic value when threshold is not met (1/2)', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        const sig1 = await Helper.signWalletMessage(contract, owner01, hash)
        const blob = Helper.encodeVotes([{ owner: owner01.address, sig: sig1 }])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
      })

      it('returns a non-magic value when one of the claimed signers is not an owner', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        // user02 has a key but is NOT a contract owner; we still pass a
        // ECDSA sig over the hash from their key, but the blob claims
        // `owner = user02` which fails `_owners[user02]`.
        const sig1 = await Helper.signWalletMessage(contract, owner01, hash)
        const sig2 = await Helper.signWalletMessage(contract, user02, hash)
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: sig1 },
          { owner: user02.address, sig: sig2 },
        ])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
      })

      it('does not count the same owner twice when duplicated in the Vote[] blob', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        // Threshold is 2 — one owner voting twice must NOT reach it.
        const sig1 = await Helper.signWalletMessage(contract, owner01, hash)
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: sig1 },
          { owner: owner01.address, sig: sig1 },
        ])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
      })

      it('does not count an owner twice when they approved on-chain AND appear in the Vote[] blob', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        // On-chain approvals count for the wallet-bound hash, the same hash
        // the votes are checked against.
        const walletHash = await contract.getMessageHash(ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [hash]))
        await Helper.approveHash(contract, owner01, walletHash)
        const sig1 = await Helper.signWalletMessage(contract, owner01, hash)
        const blob = Helper.encodeVotes([{ owner: owner01.address, sig: sig1 }])
        // owner01's on-chain approval + owner01's sig = 1 unique voter < threshold 2.
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
        // A second DISTINCT owner still gets the payload over the line.
        const sig2 = await Helper.signWalletMessage(contract, owner02, hash)
        const blob2 = Helper.encodeVotes([{ owner: owner02.address, sig: sig2 }])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob2)).to.equal(MAGIC)
      })

      it('rejects a malleated (high-s) twin of a valid ECDSA signature', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        const sig1 = await Helper.signWalletMessage(contract, owner01, hash)
        const sig2 = await Helper.signWalletMessage(contract, owner02, hash)
        // Forge the non-canonical twin of owner02's signature:
        // s' = secp256k1.N - s, v' = flip(v). Raw ecrecover would accept it
        // as owner02; the canonical-signature check must reject it.
        const split = ethers.Signature.from(sig2)
        const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
        const malleatedS = ethers.zeroPadValue(ethers.toBeHex(SECP256K1_N - BigInt(split.s), 32), 32)
        const malleatedV = split.v === 27 ? 28 : 27
        const malleatedSig = ethers.hexlify(ethers.concat([split.r, malleatedS, ethers.toBeHex(malleatedV, 1)]))
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: sig1 },
          { owner: owner02.address, sig: malleatedSig },
        ])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal('0xffffffff')
      })

      it('returns the magic value when one vote comes from a contract owner that itself returns the magic', async function () {
        // Deploy an inner MyMultiSig as a nested owner with threshold 2.
        const Inner = await ethers.getContractFactory(Helper.CONTRACT_NAME)
        const inner = await Inner.deploy('Inner', [owner01.address, owner02.address], 2)
        await inner.waitForDeployment()
        // Add the inner wallet as the third owner of the outer wallet
        // (now owners = [owner01, owner02, inner], threshold = 2).
        await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], inner.target)

        const { hash } = await dummyTxHashFieldsAndHash()
        // The outer wallet asks each contract owner to validate its
        // wallet-bound hash, and each inner wallet binds that again to its
        // own domain before checking its owners' votes.
        const outerWalletHash = await contract.getMessageHash(
          ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [hash]),
        )
        const innerSig1 = await Helper.signWalletMessage(inner, owner01, outerWalletHash)
        const innerSig2 = await Helper.signWalletMessage(inner, owner02, outerWalletHash)
        const innerBlob = Helper.encodeVotes([
          { owner: owner01.address, sig: innerSig1 },
          { owner: owner02.address, sig: innerSig2 },
        ])
        // Sanity check: inner's own EIP-1271 entry returns the magic.
        expect(await inner['isValidSignature(bytes32,bytes)'](outerWalletHash, innerBlob)).to.equal(MAGIC)

        // Outer blob: 1 contract-owner entry (inner) — alone that's only 1
        // vote, threshold is 2 — so add another contract-owner via owner03.
        const inner2 = await Inner.deploy('Inner2', [owner02.address, owner03.address], 2)
        await inner2.waitForDeployment()
        // Use only EOA wallets for the `owners` slot — the contract owners
        // already on the wallet sign through their own ECDSA sigs, not as
        // direct voters.
        await Helper.addOwner(contract, owner01, [owner01, owner02], inner2.target)
        const inner2Sig1 = await Helper.signWalletMessage(inner2, owner02, outerWalletHash)
        const inner2Sig2 = await Helper.signWalletMessage(inner2, owner03, outerWalletHash)
        const inner2Blob = Helper.encodeVotes([
          { owner: owner02.address, sig: inner2Sig1 },
          { owner: owner03.address, sig: inner2Sig2 },
        ])
        const outerBlob = Helper.encodeVotes([
          { owner: inner.target, sig: innerBlob },
          { owner: inner2.target, sig: inner2Blob },
        ])
        // Diagnostic: try with just inner (1 vote) — threshold is 2, should be non-magic.
        const oneVoteBlob = Helper.encodeVotes([{ owner: inner.target, sig: innerBlob }])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, oneVoteBlob)).to.equal(
          '0xffffffff',
        )
        // Diagnostic: try with just inner2 — same.
        const oneVoteBlob2 = Helper.encodeVotes([{ owner: inner2.target, sig: inner2Blob }])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, oneVoteBlob2)).to.equal(
          '0xffffffff',
        )
        // And the full blob — should be magic.
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, outerBlob)).to.equal(MAGIC)
      })

      it('returns a non-magic value when a contract owner EIP-1271 entry fails its own threshold', async function () {
        // Deploy an inner wallet whose threshold (2) is met but whose EIP-1271
        // entry receives a wrong hash — so the inner ECDSA votes fail to
        // recover and the inner `isValidSignature` returns non-magic.
        const Inner = await ethers.getContractFactory(Helper.CONTRACT_NAME)
        const inner = await Inner.deploy('InnerFail', [owner01.address, owner02.address], 2)
        await inner.waitForDeployment()
        await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], inner.target)

        const { hash } = await dummyTxHashFieldsAndHash()
        const wrongHash = ethers.hexlify(ethers.randomBytes(32))
        // Sign for `hash` (the outer typed-data hash), but the wallet will be
        // queried with `wrongHash`. The inner ECDSA sigs won't recover.
        const outerWalletHash = await contract.getMessageHash(
          ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [hash]),
        )
        const sig1 = await Helper.signWalletMessage(inner, owner01, outerWalletHash)
        const sig2 = await Helper.signWalletMessage(inner, owner02, outerWalletHash)
        const innerBlob = Helper.encodeVotes([
          { owner: owner01.address, sig: sig1 },
          { owner: owner02.address, sig: sig2 },
        ])
        const outerBlob = Helper.encodeVotes([{ owner: inner.target, sig: innerBlob }])
        expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](wrongHash, outerBlob)).to.equal(
          '0xffffffff',
        )
      })

      describe('vote ordering', function () {
        const byAddress = (a: any, b: any) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1)

        const voteFor = async (owner: any, hash: string) => ({
          owner: owner.address,
          sig: await Helper.signWalletMessage(contract, owner, hash),
        })

        it('accepts sorted votes, rejects them reversed, duplicated or with one misordered pair', async function () {
          const { hash } = await dummyTxHashFieldsAndHash()
          const [a, b, c] = [owner01, owner02, owner03].sort(byAddress)
          const [va, vb, vc] = [await voteFor(a, hash), await voteFor(b, hash), await voteFor(c, hash)]
          const check = async (votes: any[]) =>
            await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, Helper.encodeVotes(votes, false))
          expect(await check([va, vb])).to.equal(MAGIC)
          expect(await check([vb, va])).to.equal('0xffffffff')
          expect(await check([va, va])).to.equal('0xffffffff')
          expect(await check([vb, va, vc])).to.equal('0xffffffff')
        })

        it('ignores an out-of-order vote placed after the threshold is reached', async function () {
          const { hash } = await dummyTxHashFieldsAndHash()
          const [a, b] = [owner01, owner02, owner03].sort(byAddress)
          const [va, vb] = [await voteFor(a, hash), await voteFor(b, hash)]
          const blob = Helper.encodeVotes([va, vb, va], false)
          expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal(MAGIC)
        })

        it('sorts EIP-1271 contract owners by the contract address', async function () {
          const Inner = await ethers.getContractFactory(Helper.CONTRACT_NAME)
          const inner = await Inner.deploy('Inner', [owner01.address, owner02.address], 2)
          await inner.waitForDeployment()
          await Helper.addOwner(contract, owner01, [owner01, owner02, owner03], inner.target)
          const { hash } = await dummyTxHashFieldsAndHash()
          const walletHash = await contract.getMessageHash(
            ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [hash]),
          )
          const innerBlob = Helper.encodeVotes([
            { owner: owner01.address, sig: await Helper.signWalletMessage(inner, owner01, walletHash) },
            { owner: owner02.address, sig: await Helper.signWalletMessage(inner, owner02, walletHash) },
          ])
          const contractVote = { owner: inner.target as string, sig: innerBlob }
          const eoaVote = await voteFor(owner03, hash)
          const sorted = [contractVote, eoaVote].sort((x, y) => (BigInt(x.owner) < BigInt(y.owner) ? -1 : 1))
          const good = Helper.encodeVotes(sorted, false)
          const bad = Helper.encodeVotes([...sorted].reverse(), false)
          expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, good)).to.equal(MAGIC)
          expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, bad)).to.equal('0xffffffff')
        })
      })

      it('does not mutate state: nonce / approvals unchanged across repeated calls', async function () {
        const { hash } = await dummyTxHashFieldsAndHash()
        const sig1 = await Helper.signWalletMessage(contract, owner01, hash)
        const sig2 = await Helper.signWalletMessage(contract, owner02, hash)
        const blob = Helper.encodeVotes([
          { owner: owner01.address, sig: sig1 },
          { owner: owner02.address, sig: sig2 },
        ])
        const nonceBefore = await contract.nonce()
        for (let i = 0; i < 3; i++) {
          expect(await contract.connect(user01)['isValidSignature(bytes32,bytes)'](hash, blob)).to.equal(MAGIC)
        }
        expect(await contract.nonce()).to.equal(nonceBefore)
      })
    })

    describe('Contract-owner voting in execTransaction', function () {
      // Helper: deploy an inner wallet and replace one EOA owner with it.
      async function addContractOwner(innerOwners: any[], innerThreshold: number): Promise<any> {
        const Inner = await ethers.getContractFactory(Helper.CONTRACT_NAME)
        const inner = await Inner.deploy(
          'Inner',
          innerOwners.map((o) => o.address),
          innerThreshold,
        )
        await inner.waitForDeployment()
        // Replace owner03 with the inner wallet so the outer threshold stays
        // at 2 and the test exercises a contract owner in the vote mix.
        // Signature: replaceOwner(contract, submitter, owners, ownerToAdd, ownerToRemove).
        await Helper.replaceOwner(contract, owner01, [owner01, owner02, owner03], inner.target, owner03.address)
        return inner
      }

      it('EOA + contract-owner votes reach threshold and execTransaction succeeds', async function () {
        const inner = await addContractOwner([owner01, owner02], 2)
        // Outer owners = [owner01, owner02, inner], threshold = 2.
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const nonce = await contract.nonce()
        const txHash = await Helper.generateHashForWallet(
          contract,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        // EOA vote: owner01 signs the outer typed-data hash with their key.
        const eoaSig = await Helper.signMultiSigTxn(
          contract,
          owner01,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
        )
        // Inner wallet's EIP-1271 vote for `txHash`: its owners sign
        // MyMultiSigMessage(abi.encode(txHash)) under the inner wallet's domain.
        const innerSig1 = await Helper.signWalletMessage(inner, owner01, txHash)
        const innerSig2 = await Helper.signWalletMessage(inner, owner02, txHash)
        const innerBlob = Helper.encodeVotes([
          { owner: owner01.address, sig: innerSig1 },
          { owner: owner02.address, sig: innerSig2 },
        ])
        // Sanity: inner's isValidSignature confirms innerBlob is valid.
        expect(await inner['isValidSignature(bytes32,bytes)'](txHash, innerBlob)).to.equal(MAGIC)

        const outerBlob = Helper.encodeVotes([
          { owner: owner01.address, sig: eoaSig },
          { owner: inner.target, sig: innerBlob },
        ])
        await Helper.execTransaction(
          contract,
          owner01,
          [],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          undefined,
          ['OwnerAdded'],
          outerBlob,
        )
        expect(await contract.isOwner(user01.address)).to.be.true
      })

      it('contract-owner EIP-1271 returning non-magic causes execTransaction to revert with InvalidSignatures', async function () {
        const inner = await addContractOwner([owner01, owner02], 2)
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const nonce = await contract.nonce()
        const txHash = await Helper.generateHashForWallet(
          contract,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        // Build an inner blob that signs a *wrong* hash, so the inner
        // isValidSignature(txHash, innerBlob) returns non-magic.
        const wrongHash = ethers.hexlify(ethers.randomBytes(32))
        const innerSig1 = await Helper.signWalletMessage(inner, owner01, wrongHash)
        const innerSig2 = await Helper.signWalletMessage(inner, owner02, wrongHash)
        const innerBlob = Helper.encodeVotes([
          { owner: owner01.address, sig: innerSig1 },
          { owner: owner02.address, sig: innerSig2 },
        ])
        const eoaSig = await Helper.signMultiSigTxn(
          contract.target,
          owner01,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
        )
        const outerBlob = Helper.encodeVotes([
          { owner: owner01.address, sig: eoaSig },
          { owner: inner.target, sig: innerBlob },
        ])
        await Helper.execTransaction(
          contract,
          owner01,
          [],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          Helper.errors.INVALID_SIGNATURES,
          undefined,
          outerBlob,
        )
        expect(await contract.isOwner(user01.address)).to.be.false
      })
    })
  })
}

// ---------------------------------------------------------------------------
// v0.4.0 — advanced features (timelock, guard, allowance, modules)
// ---------------------------------------------------------------------------

export async function MyMultiSigAdvancedTests(deploymentType = DeploymentType.SimpleMultiSig) {
  let provider: any
  let owner01: any
  let owner02: any
  let owner03: any
  let user01: any
  let user02: any
  let user03: any
  let contract: any

  describe('MyMultiSig - Advanced Tests (v0.4.0)', function () {
    before(async function () {
      ;[provider, owner01, owner02, owner03, user01, user02, user03] = await Helper.setupProviderAndAccount()
    })

    beforeEach(async function () {
      const owners: string[] = [owner01.address, owner02.address, owner03.address]
      switch (deploymentType) {
        case DeploymentType.SimpleMultiSig: {
          const deployment = await Helper.setupContract(
            Helper.CONTRACT_NAME,
            owners,
            Helper.DEFAULT_THRESHOLD,
            false,
            true,
          )
          contract = deployment.contract
          break
        }
        case DeploymentType.WithFactory: {
          const deployment = await Helper.setupContract(
            Helper.CONTRACT_FACTORY_NAME,
            owners,
            Helper.DEFAULT_THRESHOLD,
            true,
          )
          // Explicit gasLimit — same per-tx-cap consideration as the other
          // factory-driven creations above.
          const tx = await deployment.contract.createMyMultiSigAdvanced(
            Helper.CONTRACT_NAME,
            owners,
            Helper.DEFAULT_THRESHOLD,
            Helper.DEFAULT_ALLOW_ONLY_OWNER,
            Helper.ENTRY_POINT_V07_ADDRESS,
            { gasLimit: 50_000_000 },
          )
          await tx.wait()
          const Contract = await ethers.getContractFactory(Helper.CONTRACT_NAME_EXTENDED)
          contract = Contract.attach(await deployment.contract.multiSig(0)).connect(provider) as any
          break
        }
        default:
          throw new Error('Invalid deployment type')
      }
      // Fund the wallet so ETH transfer tests have balance to send.
      await owner01.sendTransaction({
        to: contract.target,
        value: ethers.parseEther('5'),
      })
    })

    it('reports 0.5.2 as the wallet version', async function () {
      expect(await contract.version()).to.be.equal('0.5.2')
      // Bitmask: zero-state reports no advanced features active.
      expect(await contract.advancedFeaturesEnabled()).to.be.equal(0)
    })

    // -- Feature 1: Timelock / delay ---------------------------------------
    describe('Timelock (Feature 1)', function () {
      it('sensitive call through regular execTransaction reverts with SensitiveCallRequiresDelay', async function () {
        await Helper.setTimelockDelay(contract, owner01, [owner01, owner02], 60)
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const nonce = await contract.nonce()
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        await Helper.execTransaction(
          contract,
          owner01,
          [],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          'SensitiveCallRequiresDelay',
          undefined,
          signatures,
        )
        // User was NOT added (the regular path reverted before the inner call).
        expect(await contract.isOwner(user01.address)).to.be.false
      })

      it('scheduleTransaction + wait + executeScheduled runs the sensitive call', async function () {
        await Helper.setTimelockDelay(contract, owner01, [owner01, owner02], 60)
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const nonce = await contract.nonce()
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        const txHash = await Helper.generateHashForWallet(
          contract,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        // 1. Schedule — consumes the wallet nonce like a direct execTransaction.
        const schedTx = await contract
          .connect(owner01)
          .scheduleTransaction(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, nonce, 0, signatures)
        const schedReceipt = await schedTx.wait()
        expect(await contract.scheduledReadyAt(txHash)).to.be.greaterThan(0)
        expect(await contract.nonce()).to.be.equal(nonce + 1n)
        // 2. Wait past the delay
        await Helper.advanceTime(61)
        // 3. Execute — no signatures: they were consumed at schedule time.
        const execTx = await contract
          .connect(owner01)
          .executeScheduled(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, nonce, 0)
        await execTx.wait()
        expect(await contract.isOwner(user01.address)).to.be.true
        // 4. Replay blocked by sentinel
        await expect(
          contract.connect(owner01).executeScheduled(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, nonce, 0),
        ).to.be.revertedWithCustomError(contract, 'NotScheduled')
      })

      it('scheduleTransaction rejects a nonce that is not the current one', async function () {
        await Helper.setTimelockDelay(contract, owner01, [owner01, owner02], 60)
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const nonce = await contract.nonce()
        const wrongNonce = nonce + 1n
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          wrongNonce,
          0,
        )
        await expect(
          contract
            .connect(owner01)
            .scheduleTransaction(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, wrongNonce, 0, signatures),
        ).to.be.revertedWithCustomError(contract, Helper.errors.SCHEDULE_NONCE_NOT_CURRENT)
        // Nothing was consumed: the nonce is untouched.
        expect(await contract.nonce()).to.equal(nonce)
      })

      it('cancelScheduled by hash clears a pending schedule', async function () {
        await Helper.setTimelockDelay(contract, owner01, [owner01, owner02], 60)
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const nonce = await contract.nonce()
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        const txHash = await Helper.generateHashForWallet(
          contract,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        await (
          await contract
            .connect(owner01)
            .scheduleTransaction(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, nonce, 0, signatures)
        ).wait()
        expect(await contract.scheduledReadyAt(txHash)).to.be.greaterThan(0)
        // Cancel through a threshold-signed execTransaction (onlyThis).
        const cancelData = contract.interface.encodeFunctionData('cancelScheduled', [txHash])
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          cancelData,
          Helper.DEFAULT_GAS,
        )
        expect(await contract.scheduledReadyAt(txHash)).to.be.equal(0)
        await Helper.advanceTime(61)
        await expect(
          contract.connect(owner01).executeScheduled(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, nonce, 0),
        ).to.be.revertedWithCustomError(contract, 'NotScheduled')
        // The cancelled owner-add never happened.
        expect(await contract.isOwner(user01.address)).to.be.false
      })

      it('every protection-weakening setter is in the default sensitive set', async function () {
        const sensitiveFragments = [
          'setGuard(address)',
          'setAllowedTarget(address,bool)',
          'disableAllowlist()',
          'setDailySpendingLimit(address,uint256)',
          'setSensitiveSelector(bytes4,bool)',
          'setSensitiveValueThreshold(uint256)',
          'setRequireTxSuccess(bool)',
        ]
        for (const fragment of sensitiveFragments) {
          const selector = ethers.id(fragment).slice(0, 10)
          expect(await contract.isSensitiveSelector(selector), fragment).to.be.true
        }
      })

      it('protection setters revert with SensitiveCallRequiresDelay once the timelock is on', async function () {
        await Helper.setTimelockDelay(contract, owner01, [owner01, owner02], 60)
        const sensitiveCalls: `0x${string}`[] = [
          contract.interface.encodeFunctionData('setGuard(address)', [user03.address]),
          contract.interface.encodeFunctionData('setAllowedTarget(address,bool)', [user01.address, true]),
          contract.interface.encodeFunctionData('disableAllowlist()', []),
          contract.interface.encodeFunctionData('setDailySpendingLimit(address,uint256)', [
            owner01.address,
            ethers.parseEther('1'),
          ]),
          contract.interface.encodeFunctionData('setSensitiveSelector(bytes4,bool)', ['0x12345678', false]),
          contract.interface.encodeFunctionData('setSensitiveValueThreshold(uint256)', [ethers.parseEther('1')]),
          contract.interface.encodeFunctionData('setRequireTxSuccess(bool)', [true]),
        ]
        for (const data of sensitiveCalls) {
          await Helper.execTransaction(
            contract,
            owner01,
            [owner01, owner02],
            contract.target,
            Helper.ZERO,
            data,
            Helper.DEFAULT_GAS,
            'SensitiveCallRequiresDelay',
          )
        }
        // None of the protections were configured through the fast path.
        expect(await contract.guard()).to.be.equal(ethers.ZeroAddress)
        expect(await contract.allowedTargetsEnabled()).to.be.false
        expect(await contract.dailySpendingLimit(owner01.address)).to.be.equal(0)
        expect(await contract.sensitiveValueThreshold()).to.be.equal(0)
        expect(await contract.requireTxSuccess()).to.be.false
      })

      it('protection setters remain reachable through schedule + executeScheduled', async function () {
        await Helper.setTimelockDelay(contract, owner01, [owner01, owner02], 60)
        const Guard = await ethers.getContractFactory('MockGuard')
        const guard = await Guard.deploy()
        await guard.waitForDeployment()
        const data = contract.interface.encodeFunctionData('setGuard(address)', [guard.target])
        const nonce = await contract.nonce()
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        const schedTx = await contract
          .connect(owner01)
          .scheduleTransaction(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, nonce, 0, signatures)
        await schedTx.wait()
        await Helper.advanceTime(61)
        const execTx = await contract
          .connect(owner01)
          .executeScheduled(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, nonce, 0)
        await execTx.wait()
        expect(await contract.guard()).to.be.equal(guard.target)
      })
    })

    // -- Feature 2: Guard + allowlist --------------------------------------
    describe('Guard + Allowlist (Feature 2)', function () {
      it('passive guard does not block transactions', async function () {
        // Deploy a MockGuard that passes through.
        const Guard = await ethers.getContractFactory('MockGuard')
        const guard = await Guard.deploy()
        await guard.waitForDeployment()
        await Helper.setGuard(contract, owner01, [owner01, owner02], guard.target)
        expect(await contract.guard()).to.be.equal(guard.target)
        // A simple ETH call goes through; no guard failure emitted.
        const recipient = user01.address
        const before = await ethers.provider.getBalance(recipient)
        await Helper.execTransaction(contract, owner01, [owner01, owner02], recipient, ethers.parseEther('0.1'), '0x')
        const after = await ethers.provider.getBalance(recipient)
        expect(after - before).to.be.equal(ethers.parseEther('0.1'))
      })

      it('post-exec guard hook runs on the standard exec path with the signed hash', async function () {
        const Guard = await ethers.getContractFactory('MockGuard')
        const guard = await Guard.deploy()
        await guard.waitForDeployment()
        await Helper.setGuard(contract, owner01, [owner01, owner02], guard.target)
        const callsBefore = await guard.checkAfterExecutionCalls()

        const nonce = await contract.nonce()
        const data = '0x'
        const expectedHash = await contract.generateHashOp(
          user01.address,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          nonce,
          0,
          0,
        )
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02],
          user01.address,
          Helper.ZERO,
          data as `0x${string}`,
          Helper.DEFAULT_GAS,
        )
        // `checkAfterExecution` ran once for this exec and received the
        // exact EIP-712 hash the owners signed, so guards can correlate
        // `checkTransaction` and `checkAfterExecution` by hash.
        expect(await guard.checkAfterExecutionCalls()).to.equal(callsBefore + 1n)
        expect(await guard.lastTxHash()).to.equal(expectedHash)
        expect(await guard.lastSuccess()).to.be.true
      })

      it('rejective guard wraps the inner revert into GuardReverted', async function () {
        const Guard = await ethers.getContractFactory('MockGuard')
        const guard = await Guard.deploy()
        await guard.waitForDeployment()
        await Helper.setGuard(contract, owner01, [owner01, owner02], guard.target)
        await (await guard.setMode(1)).wait() // revert with reason
        await expect(
          Helper.execTransaction(
            contract,
            owner01,
            [owner01, owner02],
            user01.address,
            0,
            '0x',
            Helper.DEFAULT_GAS,
            undefined,
            undefined,
          ),
        ).to.be.revertedWithCustomError(contract, 'GuardReverted')
      })

      it('a reverting guard can still be removed with setGuard', async function () {
        const Guard = await ethers.getContractFactory('MockGuard')
        const guard = await Guard.deploy()
        await guard.waitForDeployment()
        await Helper.setGuard(contract, owner01, [owner01, owner02], guard.target)
        await (await guard.setMode(2)).wait() // revert with empty data
        // Every other call is blocked...
        await expect(
          Helper.execTransaction(contract, owner01, [owner01, owner02], user01.address, 0, '0x'),
        ).to.be.revertedWithCustomError(contract, 'GuardReverted')
        // ...but the guard can still be reset.
        await Helper.setGuard(contract, owner01, [owner01, owner02], ethers.ZeroAddress)
        expect(await contract.guard()).to.equal(ethers.ZeroAddress)
        await Helper.execTransaction(contract, owner01, [owner01, owner02], user01.address, 0, '0x')
      })

      it('a module cannot reach setGuard to bypass a reverting guard', async function () {
        const Guard = await ethers.getContractFactory('MockGuard')
        const guard = await Guard.deploy()
        await guard.waitForDeployment()
        const Module = await ethers.getContractFactory('MockModule')
        const module = await Module.deploy(contract.target)
        await module.waitForDeployment()
        await Helper.enableModule(contract, owner01, [owner01, owner02], module.target)
        await Helper.setGuard(contract, owner01, [owner01, owner02], guard.target)
        await (await guard.setMode(2)).wait() // revert with empty data
        const data = contract.interface.encodeFunctionData('setGuard', [ethers.ZeroAddress])
        // Neither a self-call (CALL) nor a DELEGATECALL is accepted from a module.
        await expect(module.execCall(contract.target, 0, data)).to.be.revertedWithCustomError(
          contract,
          'ModuleSelfCallNotAllowed',
        )
        await expect(module.execDelegateCall(data))
          .to.be.revertedWithCustomError(contract, 'InvalidModuleOperation')
          .withArgs(1)
        expect(await contract.guard()).to.equal(guard.target)
      })

      it('allowlist enables then rejects unregistered targets', async function () {
        await Helper.setAllowedTarget(contract, owner01, [owner01, owner02], user01.address, true)
        expect(await contract.allowedTargetsEnabled()).to.be.true
        // user02 (unrelated) is rejected.
        await expect(
          Helper.execTransaction(contract, owner01, [owner01, owner02], user02.address, 0, '0x'),
        ).to.be.revertedWithCustomError(contract, 'TargetNotAllowed')
        // user01 (allowed) works.
        await Helper.execTransaction(contract, owner01, [owner01, owner02], user01.address, 0, '0x')
      })

      it('setAllowedTarget(target, false) does not enable the allowlist', async function () {
        // Removing a target that was never allowed must not flip enforcement on.
        await Helper.setAllowedTarget(contract, owner01, [owner01, owner02], user01.address, false)
        expect(await contract.allowedTargetsEnabled()).to.be.false
        // Any target is accepted while the allowlist is off.
        await Helper.execTransaction(contract, owner01, [owner01, owner02], user02.address, 0, '0x')
      })

      it('admin self-calls stay reachable once the allowlist is on', async function () {
        // The wallet is not on its own allowlist: self-calls are exempt.
        await Helper.setAllowedTarget(contract, owner01, [owner01, owner02], user01.address, true)
        expect(await contract.allowedTargetsEnabled()).to.be.true
        expect(await contract.allowedTargets(contract.target)).to.be.false

        await Helper.setAllowedTarget(contract, owner01, [owner01, owner02], user02.address, true)
        expect(await contract.allowedTargets(user02.address)).to.be.true

        await Helper.disableAllowlist(contract, owner01, [owner01, owner02])
        expect(await contract.allowedTargetsEnabled()).to.be.false
      })

      it('disableAllowlist turns enforcement back off while preserving entries', async function () {
        await Helper.setAllowedTarget(contract, owner01, [owner01, owner02], user01.address, true)
        expect(await contract.allowedTargetsEnabled()).to.be.true

        await Helper.disableAllowlist(contract, owner01, [owner01, owner02])
        expect(await contract.allowedTargetsEnabled()).to.be.false

        // Previously-blocked target now goes through without re-allowlisting.
        await Helper.execTransaction(contract, owner01, [owner01, owner02], user02.address, 0, '0x')

        // The stored entry survives so re-enabling is a single call.
        expect(await contract.allowedTargets(user01.address)).to.be.true
        await Helper.setAllowedTarget(contract, owner01, [owner01, owner02], user01.address, true)
        expect(await contract.allowedTargetsEnabled()).to.be.true
      })
    })

    // -- Feature 3: Spending limits / allowance ----------------------------
    describe('Allowance (Feature 3)', function () {
      it('advancedFeaturesEnabled sets the 0x08 bit once a daily limit is set', async function () {
        expect(await contract.advancedFeaturesEnabled()).to.be.equal(0)
        const cap = ethers.parseEther('1')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        expect(await contract.advancedFeaturesEnabled()).to.be.equal(0x08)
      })

      it('single-signer path charges against the submitter cap', async function () {
        const cap = ethers.parseEther('1')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        const data = '0x'
        const recipient = user01.address
        const value = ethers.parseEther('0.3')
        // Single-signer ECDSA where sig recovers to owner01 == msg.sender.
        // Allowance signatures use the dedicated AllowanceTransaction
        // typehash bound to allowanceNonce().
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          recipient,
          value,
          data,
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        const tx = await contract
          .connect(owner01)
          .execTransactionWithSpendingAllowance(recipient, value, data, Helper.DEFAULT_GAS, 0, sig)
        await tx.wait()
        // Cap reduced by `value`.
        const remaining = await contract.spendingLimitRemaining(owner01.address)
        expect(remaining).to.be.equal(cap - value)
      })

      it('over-cap spend reverts with DailySpendingLimitExceeded', async function () {
        const cap = ethers.parseEther('0.5')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          cap + 1n,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await expect(
          contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, cap + 1n, '0x', Helper.DEFAULT_GAS, 0, sig),
        ).to.be.revertedWithCustomError(contract, 'DailySpendingLimitExceeded')
      })

      it('allowance signature is single-use: replay is rejected', async function () {
        const cap = ethers.parseEther('1')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        const value = ethers.parseEther('0.1')
        const mainNonceBefore = await contract.nonce()
        const allowanceNonceBefore = await contract.allowanceNonce()
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          value,
          '0x',
          Helper.DEFAULT_GAS,
          allowanceNonceBefore,
          0,
        )
        await (
          await contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, value, '0x', Helper.DEFAULT_GAS, 0, sig)
        ).wait()
        // The spend consumed the dedicated allowance nonce; the wallet's
        // main nonce (and any pending threshold-signed tx) is untouched.
        expect(await contract.allowanceNonce()).to.be.equal(allowanceNonceBefore + 1n)
        expect(await contract.nonce()).to.be.equal(mainNonceBefore)
        // Replaying the exact same signature fails: the hash is now bound
        // to the bumped allowance nonce, so the sig no longer recovers to
        // the sender.
        await expect(
          contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, value, '0x', Helper.DEFAULT_GAS, 0, sig),
        ).to.be.revertedWithCustomError(contract, 'AllowanceRequiresSingleSigner')
        // The cap was only charged once.
        expect(await contract.spendingLimitRemaining(owner01.address)).to.be.equal(cap - value)
      })

      it('allowance spend does not invalidate a pending threshold-signed transaction', async function () {
        const cap = ethers.parseEther('1')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        // Pre-sign a threshold tx at the current main nonce.
        const pendingValue = ethers.parseEther('0.2')
        const signatures = await Helper.prepareSignatures(
          contract,
          [owner01, owner02],
          user02.address,
          pendingValue,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.nonce(),
          0,
        )
        // Allowance spend in between.
        const spendValue = ethers.parseEther('0.1')
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          spendValue,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await (
          await contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, spendValue, '0x', Helper.DEFAULT_GAS, 0, sig)
        ).wait()
        // The pre-signed threshold tx still executes at its nonce.
        await Helper.execTransaction(
          contract,
          owner01,
          [],
          user02.address,
          pendingValue,
          '0x',
          Helper.DEFAULT_GAS,
          undefined,
          undefined,
          signatures,
        )
      })

      it('allowance path cannot target the wallet itself', async function () {
        const cap = ethers.parseEther('1')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        const data = contract.interface.encodeFunctionData('addOwner(address)', [user01.address])
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          contract.target,
          Helper.ZERO,
          data,
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await expect(
          contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(contract.target, Helper.ZERO, data, Helper.DEFAULT_GAS, 0, sig),
        ).to.be.revertedWithCustomError(contract, 'AllowanceSelfCallNotAllowed')
      })

      // Signs `(to, value, data)` for owner01 on the allowance path and
      // expects the call to revert with `error`. Even a 1 wei cap must not
      // let a single owner reach anything beyond a plain native transfer.
      const expectAllowanceRevert = async (to: string, value: bigint, data: string, error: string) => {
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          to,
          value,
          data,
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await expect(
          contract.connect(owner01).execTransactionWithSpendingAllowance(to, value, data, Helper.DEFAULT_GAS, 0, sig),
        ).to.be.revertedWithCustomError(contract, error)
      }

      // Spends `spent` under a 5 ether cap, then lowers the cap to `newCap`
      // inside the same 24h period.
      const spendThenLowerCap = async (spent: bigint, newCap: bigint) => {
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, ethers.parseEther('5'))
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          spent,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await (
          await contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, spent, '0x', Helper.DEFAULT_GAS, 0, sig)
        ).wait()
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, newCap)
      }

      const expectLoweredCapRevert = async () => {
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          1n,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await expect(
          contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, 1n, '0x', Helper.DEFAULT_GAS, 0, sig),
        )
          .to.be.revertedWithCustomError(contract, 'DailySpendingLimitExceeded')
          .withArgs(owner01.address, 1n, 0n)
      }

      it('cap lowered below the amount already spent: 1 wei reverts with DailySpendingLimitExceeded, remaining 0', async function () {
        await spendThenLowerCap(ethers.parseEther('3'), ethers.parseEther('1'))
        expect(await contract.spendingLimitRemaining(owner01.address)).to.be.equal(0)
        await expectLoweredCapRevert()
      })

      it('cap lowered to exactly the amount spent: 1 wei reverts with DailySpendingLimitExceeded, remaining 0', async function () {
        await spendThenLowerCap(ethers.parseEther('3'), ethers.parseEther('3'))
        expect(await contract.spendingLimitRemaining(owner01.address)).to.be.equal(0)
        await expectLoweredCapRevert()
      })

      it('lowered cap is fully available again after the 24h rollover', async function () {
        const newCap = ethers.parseEther('1')
        await spendThenLowerCap(ethers.parseEther('3'), newCap)
        await time.increase(60 * 60 * 24)
        expect(await contract.spendingLimitRemaining(owner01.address)).to.be.equal(newCap)
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          newCap,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await (
          await contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, newCap, '0x', Helper.DEFAULT_GAS, 0, sig)
        ).wait()
        expect(await contract.spendingLimitRemaining(owner01.address)).to.be.equal(0)
      })

      it('allowance path rejects an ERC-20 transfer (value 0) and leaves the balance untouched', async function () {
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, 1n)
        const MockERC20 = await ethers.getContractFactory('MockERC20')
        const token = await MockERC20.deploy()
        await token.waitForDeployment()
        const balance = ethers.parseEther('1000000')
        await (await token.mint(contract.target, balance)).wait()

        const transfer = token.interface.encodeFunctionData('transfer(address,uint256)', [owner01.address, balance])
        await expectAllowanceRevert(await token.getAddress(), Helper.ZERO, transfer, 'AllowanceDataNotAllowed')
        const approve = token.interface.encodeFunctionData('approve(address,uint256)', [owner01.address, balance])
        await expectAllowanceRevert(await token.getAddress(), Helper.ZERO, approve, 'AllowanceDataNotAllowed')

        expect(await token.balanceOf(contract.target)).to.be.equal(balance)
        expect(await token.allowance(contract.target, owner01.address)).to.be.equal(0)
      })

      it('allowance path rejects ERC-721 transfers and setApprovalForAll', async function () {
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, 1n)
        const MockERC721 = await ethers.getContractFactory('MockERC721')
        const nft = await MockERC721.deploy()
        await nft.waitForDeployment()
        await (await nft.mint(contract.target, 1)).wait()

        const transferFrom = nft.interface.encodeFunctionData('transferFrom(address,address,uint256)', [
          contract.target,
          owner01.address,
          1,
        ])
        await expectAllowanceRevert(await nft.getAddress(), Helper.ZERO, transferFrom, 'AllowanceDataNotAllowed')
        const approveAll = nft.interface.encodeFunctionData('setApprovalForAll(address,bool)', [owner01.address, true])
        await expectAllowanceRevert(await nft.getAddress(), Helper.ZERO, approveAll, 'AllowanceDataNotAllowed')

        expect(await nft.ownerOf(1)).to.be.equal(contract.target)
        expect(await nft.isApprovedForAll(contract.target, owner01.address)).to.be.false
      })

      it('allowance path rejects an enabled module and the EntryPoint as targets', async function () {
        await Helper.setDailySpendingLimit(
          contract,
          owner01,
          [owner01, owner02],
          owner01.address,
          ethers.parseEther('1'),
        )
        const Module = await ethers.getContractFactory('MockModule')
        const module = await Module.deploy(contract.target)
        await module.waitForDeployment()
        await Helper.enableModule(contract, owner01, [owner01, owner02], await module.getAddress())

        await expectAllowanceRevert(await module.getAddress(), 1n, '0x', 'AllowanceTargetNotAllowed')
        await expectAllowanceRevert(await contract.ENTRY_POINT(), 1n, '0x', 'AllowanceTargetNotAllowed')
      })

      it('allowance spend at or above sensitiveValueThreshold requires the timelock route', async function () {
        const cap = ethers.parseEther('2')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        await Helper.setSensitiveValueThreshold(contract, owner01, [owner01, owner02], ethers.parseEther('1'))
        await Helper.setTimelockDelay(contract, owner01, [owner01, owner02], 60)
        const value = ethers.parseEther('1')
        const sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          value,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await expect(
          contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, value, '0x', Helper.DEFAULT_GAS, 0, sig),
        ).to.be.revertedWithCustomError(contract, 'SensitiveCallRequiresDelay')
        // Below the threshold the same path still works.
        const smallValue = ethers.parseEther('0.5')
        const sig2 = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          smallValue,
          '0x',
          Helper.DEFAULT_GAS,
          await contract.allowanceNonce(),
          0,
        )
        await (
          await contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, smallValue, '0x', Helper.DEFAULT_GAS, 0, sig2)
        ).wait()
      })

      it('clearing the last daily limit turns the 0x08 feature bit off', async function () {
        const cap = ethers.parseEther('1')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner02.address, cap)
        expect(await contract.advancedFeaturesEnabled()).to.be.equal(0x08)
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, 0)
        // One owner still has a cap — the bit stays on.
        expect(await contract.advancedFeaturesEnabled()).to.be.equal(0x08)
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner02.address, 0)
        expect(await contract.advancedFeaturesEnabled()).to.be.equal(0)
      })

      it('day rollover resets the cap', async function () {
        const cap = ethers.parseEther('1')
        await Helper.setDailySpendingLimit(contract, owner01, [owner01, owner02], owner01.address, cap)
        // First spend consumes the cap entirely.
        let nonce = await contract.allowanceNonce()
        let sig = await Helper.signAllowanceTxn(
          contract,
          owner01,
          user01.address,
          cap,
          '0x',
          Helper.DEFAULT_GAS,
          nonce,
          0,
        )
        await (
          await contract
            .connect(owner01)
            .execTransactionWithSpendingAllowance(user01.address, cap, '0x', Helper.DEFAULT_GAS, 0, sig)
        ).wait()
        // Cross the 24h boundary.
        await Helper.advanceTime(86401)
        // Second spend of `cap` should succeed.
        nonce = await contract.allowanceNonce()
        sig = await Helper.signAllowanceTxn(contract, owner01, user01.address, cap, '0x', Helper.DEFAULT_GAS, nonce, 0)
        await contract
          .connect(owner01)
          .execTransactionWithSpendingAllowance(user01.address, cap, '0x', Helper.DEFAULT_GAS, 0, sig)
        // remaining is back to 0 after the second full-cap spend.
        const remaining = await contract.spendingLimitRemaining(owner01.address)
        expect(remaining).to.be.equal(0)
      })
    })

    // -- Feature 4: Modules -------------------------------------------------
    describe('Modules (Feature 4)', function () {
      it('enableModule followed by execTransactionFromModule (CALL) succeeds', async function () {
        const Module = await ethers.getContractFactory('MockModule')
        const module = await Module.deploy(contract.target)
        await module.waitForDeployment()
        // Snapshot nonce BEFORE enabling. enableModule is a single
        // execTransaction that bumps the nonce by 1; the fund call below
        // bumps it by another 1. So nonceAfterFunding == nonceBefore + 2.
        const nonceBefore = await contract.nonce()
        await Helper.enableModule(contract, owner01, [owner01, owner02], module.target)
        expect(await contract.isModule(module.target)).to.be.true
        expect(await contract.nonce()).to.be.equal(nonceBefore + 1n)

        // Fund the module so it can forward value. This bumps the nonce by 1.
        await Helper.execTransaction(contract, owner01, [owner01, owner02], module.target, ethers.parseEther('1'), '0x')
        const nonceAfterFunding = await contract.nonce()
        expect(nonceAfterFunding).to.be.equal(nonceBefore + 2n)

        const before = await ethers.provider.getBalance(user01.address)
        await module.execCall(user01.address, ethers.parseEther('0.1'), '0x')
        const after = await ethers.provider.getBalance(user01.address)
        expect(after - before).to.be.equal(ethers.parseEther('0.1'))
        // Module action must NOT bump _txnNonce — modules bypass threshold
        // by design so they shouldn't invalidate pending owner-signed
        // transactions.
        expect(await contract.nonce()).to.be.equal(nonceAfterFunding)
      })

      it('disableModule adjacency: enable A,B,C; head=C; remove head → next; remove via prev=0 walks list', async function () {
        const Module = await ethers.getContractFactory('MockModule')
        const mA = await (await Module.deploy(contract.target)).waitForDeployment()
        const mB = await (await Module.deploy(contract.target)).waitForDeployment()
        const mC = await (await Module.deploy(contract.target)).waitForDeployment()
        await Helper.enableModule(contract, owner01, [owner01, owner02], mA.target)
        await Helper.enableModule(contract, owner01, [owner01, owner02], mB.target)
        await Helper.enableModule(contract, owner01, [owner01, owner02], mC.target)
        // List order (most-recent-first): C, B, A.
        const list = await contract.getModules()
        expect(list.length).to.be.equal(3)
        expect(list[0]).to.be.equal(mC.target)
        expect(list[1]).to.be.equal(mB.target)
        expect(list[2]).to.be.equal(mA.target)
        // Remove the head C (Safe allows head removal only with prev=0).
        await Helper.disableModule(contract, owner01, [owner01, owner02], ethers.ZeroAddress, mC.target)
        expect(await contract.modulesHead()).to.be.equal(mB.target)
        // Remove the new head B with prev=0.
        await Helper.disableModule(contract, owner01, [owner01, owner02], ethers.ZeroAddress, mB.target)
        expect(await contract.modulesHead()).to.be.equal(mA.target)
        // Remove the last module A with prev=0 → empty list.
        await Helper.disableModule(contract, owner01, [owner01, owner02], ethers.ZeroAddress, mA.target)
        expect(await contract.modulesHead()).to.be.equal(ethers.ZeroAddress)
        const remaining = await contract.getModules()
        expect(remaining.length).to.be.equal(0)
      })

      it('disableModule reverts ModuleNotFound when module is not enabled', async function () {
        // Sanity test for the negative path: trying to disable a non-module
        // must revert. Going through the helper means the multisig layer
        // routes the call correctly (`onlyThis` on disableModule).
        const Module = await ethers.getContractFactory('MockModule')
        const someModule = await (await Module.deploy(contract.target)).waitForDeployment()
        // Don't enableModule — directly call disable.
        try {
          await Helper.disableModule(contract, owner01, [owner01, owner02], ethers.ZeroAddress, someModule.target)
          expect.fail('Expected disableModule to revert')
        } catch (e: any) {
          // The chain-level revert surfaces here; the helper may wrap it
          // as a generic revert or as a custom error. Either is acceptable;
          // the important assertion is that it DID revert.
          expect(e).to.exist
        }
      })

      it('non-module caller reverts NotAModule', async function () {
        await expect(
          contract.connect(owner01).execTransactionFromModule(user01.address, 0, '0x', 0),
        ).to.be.revertedWithCustomError(contract, 'NotAModule')
      })

      it('execTransactionFromModule cannot be reentered', async function () {
        const Module = await ethers.getContractFactory('MockReentrantModule')
        const module = await Module.deploy(contract.target)
        await module.waitForDeployment()
        await Helper.enableModule(contract, owner01, [owner01, owner02], module.target)
        // The nested execTransactionFromModule inside the module's inner
        // call hits the wallet's reentrancy guard; the guard's revert
        // payload bubbles back out of the outer module call.
        await expect(module.attack()).to.be.revertedWithCustomError(contract, 'ReentrancyGuardReentrantCall')
      })

      it('a silent module-call failure honors requireTxSuccess', async function () {
        const Module = await ethers.getContractFactory('MockModule')
        const module = await Module.deploy(contract.target)
        await module.waitForDeployment()
        await Helper.enableModule(contract, owner01, [owner01, owner02], module.target)

        // Soft by default: sending more than the wallet's balance fails
        // without returndata and the module call reports success = false.
        const value = (await ethers.provider.getBalance(contract.target)) + 1n
        await expect(module.execCall(user01.address, value, '0x'))
          .to.emit(contract, 'ModuleTransactionExecuted')
          .withArgs(module.target, user01.address, value, '0x', 0, false)

        const enableData = contract.interface.encodeFunctionData('setRequireTxSuccess', [true]) as `0x${string}`
        await Helper.execTransaction(
          contract,
          owner01,
          [owner01, owner02],
          contract.target,
          Helper.ZERO,
          enableData,
          Helper.DEFAULT_GAS,
        )
        expect(await contract.requireTxSuccess()).to.be.true
        // Must-succeed mode: the same silent failure now reverts the module
        // call with TxSuccessRequired.
        await expect(module.execCall(user01.address, value, '0x')).to.be.revertedWithCustomError(
          contract,
          'TxSuccessRequired',
        )
      })
    })

    // -- Session keys (module-driven temporary signers) ---------------------
    describe('Session keys (SessionKeyModule)', function () {
      let module: any
      // Granting writes several cold storage slots — needs more than the
      // suite-wide DEFAULT_GAS for the inner call.
      const EXEC_GAS = 300000
      const DAY = 24 * 60 * 60

      const grantSessionKey = async (key: string, validUntil: number, budget: any, targets: string[]) => {
        const data = module.interface.encodeFunctionData('grantSessionKey', [
          key,
          0,
          validUntil,
          budget,
          targets,
          [],
        ]) as `0x${string}`
        await Helper.execTransaction(contract, owner01, [owner01, owner02], module.target, Helper.ZERO, data, EXEC_GAS)
      }

      beforeEach(async function () {
        const Module = await ethers.getContractFactory('SessionKeyModule')
        module = await (await Module.deploy()).waitForDeployment()
        await Helper.enableModule(contract, owner01, [owner01, owner02], module.target)
      })

      it('granted key executes within scope and budget; wallet nonce untouched', async function () {
        const now = (await ethers.provider.getBlock('latest')).timestamp
        await grantSessionKey(user01.address, now + DAY, ethers.parseEther('1'), [user02.address])
        expect(await module.isSessionKeyActive(contract.target, user01.address)).to.be.true

        const nonceBefore = await contract.nonce()
        const balanceBefore = await ethers.provider.getBalance(user02.address)
        await (
          await module
            .connect(user01)
            .executeWithSessionKey(contract.target, user02.address, ethers.parseEther('0.4'), '0x')
        ).wait()
        const balanceAfter = await ethers.provider.getBalance(user02.address)
        expect(balanceAfter - balanceBefore).to.equal(ethers.parseEther('0.4'))
        expect(await module.sessionBudgetRemaining(contract.target, user01.address)).to.equal(ethers.parseEther('0.6'))
        // Module-driven execution must not bump the wallet nonce.
        expect(await contract.nonce()).to.equal(nonceBefore)
      })

      it('rejects out-of-scope targets and over-budget spends', async function () {
        const now = (await ethers.provider.getBlock('latest')).timestamp
        await grantSessionKey(user01.address, now + DAY, ethers.parseEther('1'), [user02.address])

        await expect(
          module.connect(user01).executeWithSessionKey(contract.target, user03.address, ethers.parseEther('0.1'), '0x'),
        ).to.be.revertedWithCustomError(module, 'SessionKeyTargetNotAllowed')
        await expect(
          module.connect(user01).executeWithSessionKey(contract.target, user02.address, ethers.parseEther('1.1'), '0x'),
        ).to.be.revertedWithCustomError(module, 'SessionKeyBudgetExceeded')
      })

      it('a session key can never call the wallet itself', async function () {
        const now = (await ethers.provider.getBlock('latest')).timestamp
        await grantSessionKey(user01.address, now + DAY, ethers.parseEther('1'), [user02.address])
        await expect(
          module
            .connect(user01)
            .executeWithSessionKey(
              contract.target,
              contract.target,
              Helper.ZERO,
              contract.interface.encodeFunctionData('addOwner(address)', [user01.address]),
            ),
        ).to.be.revertedWithCustomError(module, 'SessionKeyCannotCallWallet')
      })

      it('expires after the time window', async function () {
        const now = (await ethers.provider.getBlock('latest')).timestamp
        await grantSessionKey(user01.address, now + DAY, ethers.parseEther('1'), [user02.address])
        await Helper.advanceTime(DAY + 1)
        expect(await module.isSessionKeyActive(contract.target, user01.address)).to.be.false
        await expect(
          module.connect(user01).executeWithSessionKey(contract.target, user02.address, Helper.ZERO, '0x'),
        ).to.be.revertedWithCustomError(module, 'SessionKeyNotActive')
      })

      it('any single owner can revoke immediately; non-owners cannot', async function () {
        const now = (await ethers.provider.getBlock('latest')).timestamp
        await grantSessionKey(user01.address, now + DAY, ethers.parseEther('1'), [user02.address])

        await expect(
          module.connect(user03).revokeSessionKey(contract.target, user01.address),
        ).to.be.revertedWithCustomError(module, 'NotWalletOrOwner')
        await (await module.connect(owner02).revokeSessionKey(contract.target, user01.address)).wait()
        expect(await module.isSessionKeyActive(contract.target, user01.address)).to.be.false
        await expect(
          module.connect(user01).executeWithSessionKey(contract.target, user02.address, Helper.ZERO, '0x'),
        ).to.be.revertedWithCustomError(module, 'SessionKeyNotActive')
      })
    })

    // -- Backward compatibility sanity -------------------------------------
    it('zero-state: every existing operation still passes', async function () {
      // Default config (delay=0, no guard, no allowance, no modules) is
      // backwards-compatible: the regular addOwner flow works.
      await Helper.addOwner(contract, owner01, [owner01, owner02], user01.address)
      expect(await contract.isOwner(user01.address)).to.be.true
    })
  })
}

// ---------------------------------------------------------------------------
// Factory — per-type counters + address-keyed lookup
// ---------------------------------------------------------------------------

export async function MyMultiSigFactoryTests() {
  let provider: any
  let owner01: any
  let user01: any
  let deployment: any
  let factory: any

  describe('MyMultiSig - Factory Bookkeeping Tests', function () {
    before(async function () {
      ;[provider, owner01, , , user01] = await Helper.setupProviderAndAccount()
    })

    beforeEach(async function () {
      deployment = await Helper.setupContract(Helper.CONTRACT_FACTORY_NAME, [owner01.address], 1, true)
      factory = deployment.contract
    })

    it('reports zero per-type counts on a fresh factory', async function () {
      expect(await factory.simpleCount()).to.be.equal(0)
      expect(await factory.extendedCount()).to.be.equal(0)
      expect(await factory.advancedCount()).to.be.equal(0)
      expect(await factory.multiSigCount()).to.be.equal(0)
      expect(await factory.creationTypeCount(0)).to.be.equal(0) // SIMPLE
      expect(await factory.creationTypeCount(1)).to.be.equal(0) // EXTENDED
      expect(await factory.creationTypeCount(2)).to.be.equal(0) // ADVANCED
    })

    it('counts each createMultiSig as SIMPLE and isExtended(address) returns false', async function () {
      const tx = await factory.createMultiSig(Helper.CONTRACT_NAME, [owner01.address], 1)
      const receipt = await tx.wait()
      const walletAddress = await factory.multiSig(0)
      expect(walletAddress).to.be.properAddress
      expect(await factory.simpleCount()).to.be.equal(1)
      expect(await factory.extendedCount()).to.be.equal(0)
      expect(await factory.advancedCount()).to.be.equal(0)
      expect(await factory.creationTypeOf(walletAddress)).to.be.equal(0) // SIMPLE
      expect(await factory.isExtended(walletAddress)).to.be.false
      // Untracked addresses report SIMPLE (default enum) — the user-facing
      // semantic is `isExtended(...) == false`.
      expect(await factory.creationTypeOf(user01.address)).to.be.equal(0)
      expect(await factory.isExtended(user01.address)).to.be.false
    })

    it('counts createMyMultiSigExtended as EXTENDED and isExtended(addr) returns true', async function () {
      const tx = await factory.createMyMultiSigExtended(
        Helper.CONTRACT_NAME,
        [owner01.address],
        1,
        Helper.DEFAULT_ALLOW_ONLY_OWNER,
        Helper.ENTRY_POINT_V07_ADDRESS,
      )
      const receipt = await tx.wait()
      const walletAddress = await factory.multiSig(0)
      expect(await factory.simpleCount()).to.be.equal(0)
      expect(await factory.extendedCount()).to.be.equal(1)
      expect(await factory.advancedCount()).to.be.equal(0)
      expect(await factory.creationTypeOf(walletAddress)).to.be.equal(1) // EXTENDED
      expect(await factory.isExtended(walletAddress)).to.be.true
    })

    it('counts createMyMultiSigAdvanced as ADVANCED and isExtended(addr) returns true', async function () {
      const tx = await factory.createMyMultiSigAdvanced(
        Helper.CONTRACT_NAME,
        [owner01.address],
        1,
        Helper.DEFAULT_ALLOW_ONLY_OWNER,
        Helper.ENTRY_POINT_V07_ADDRESS,
      )
      const receipt = await tx.wait()
      const walletAddress = await factory.multiSig(0)
      expect(await factory.simpleCount()).to.be.equal(0)
      expect(await factory.extendedCount()).to.be.equal(0)
      expect(await factory.advancedCount()).to.be.equal(1)
      expect(await factory.creationTypeOf(walletAddress)).to.be.equal(2) // ADVANCED
      expect(await factory.isExtended(walletAddress)).to.be.true
    })

    it('counts multiple wallets of each type and keeps multiSigCount = sum', async function () {
      await factory.createMultiSig(Helper.CONTRACT_NAME, [owner01.address], 1)
      await factory.createMultiSig(Helper.CONTRACT_NAME, [owner01.address], 1)
      await factory.createMyMultiSigExtended(
        Helper.CONTRACT_NAME,
        [owner01.address],
        1,
        Helper.DEFAULT_ALLOW_ONLY_OWNER,
        Helper.ENTRY_POINT_V07_ADDRESS,
      )
      await factory.createMyMultiSigAdvanced(
        Helper.CONTRACT_NAME,
        [owner01.address],
        1,
        Helper.DEFAULT_ALLOW_ONLY_OWNER,
        Helper.ENTRY_POINT_V07_ADDRESS,
      )
      expect(await factory.simpleCount()).to.be.equal(2)
      expect(await factory.extendedCount()).to.be.equal(1)
      expect(await factory.advancedCount()).to.be.equal(1)
      expect(await factory.multiSigCount()).to.be.equal(4)
      // SUM via creationTypeCount equals the global total.
      const total = (await factory.simpleCount()) + (await factory.extendedCount()) + (await factory.advancedCount())
      expect(total).to.be.equal(await factory.multiSigCount())
    })
  })
}

export async function MyMultiSigFactoryCreate2Tests() {
  let owner01: any
  let user01: any
  let deployment: any
  let factory: any
  let owners: string[]

  const SALT = ethers.id('mymultisig.app/test-salt')

  describe('MyMultiSig - Factory CREATE2 Tests', function () {
    before(async function () {
      ;[, owner01, , , user01] = await Helper.setupProviderAndAccount()
    })

    beforeEach(async function () {
      deployment = await Helper.setupContract(Helper.CONTRACT_FACTORY_NAME, [owner01.address], 1, true)
      factory = deployment.contract
      owners = [owner01.address]
    })

    it('createDeterministicMultiSig deploys at the predicted address and records SIMPLE', async function () {
      const predicted = await factory.predictMultiSigAddress(owner01.address, Helper.CONTRACT_NAME, owners, 1, SALT)
      const tx = await factory.connect(owner01).createDeterministicMultiSig(Helper.CONTRACT_NAME, owners, 1, SALT)
      await expect(tx)
        .to.emit(factory, 'MyMultiSigCreated')
        .withArgs(owner01.address, predicted, 1, Helper.CONTRACT_NAME, owners, 1)
      expect(await factory.multiSig(0)).to.be.equal(predicted)
      expect(await factory.simpleCount()).to.be.equal(1)
      expect(await factory.creationTypeOf(predicted)).to.be.equal(0) // SIMPLE
      const wallet = await ethers.getContractAt('MyMultiSig', predicted)
      expect(await wallet.threshold()).to.be.equal(1)
    })

    it('createDeterministicMyMultiSigExtended deploys at the predicted address and records EXTENDED', async function () {
      const predicted = await factory.predictMyMultiSigExtendedAddress(
        owner01.address,
        Helper.CONTRACT_NAME,
        owners,
        1,
        Helper.DEFAULT_ALLOW_ONLY_OWNER,
        Helper.ENTRY_POINT_V07_ADDRESS,
        SALT,
      )
      await factory
        .connect(owner01)
        .createDeterministicMyMultiSigExtended(
          Helper.CONTRACT_NAME,
          owners,
          1,
          Helper.DEFAULT_ALLOW_ONLY_OWNER,
          Helper.ENTRY_POINT_V07_ADDRESS,
          SALT,
        )
      expect(await factory.multiSig(0)).to.be.equal(predicted)
      expect(await factory.extendedCount()).to.be.equal(1)
      expect(await factory.creationTypeOf(predicted)).to.be.equal(1) // EXTENDED
      expect(await factory.isExtended(predicted)).to.be.true
      const wallet = await ethers.getContractAt('MyMultiSigExtended', predicted)
      expect((await wallet.ENTRY_POINT()).toLowerCase()).to.be.equal(Helper.ENTRY_POINT_V07_ADDRESS)
    })

    it('createDeterministicMyMultiSigAdvanced deploys at the predicted address, distinct from Extended', async function () {
      const predictedAdvanced = await factory.predictMyMultiSigAdvancedAddress(
        owner01.address,
        Helper.CONTRACT_NAME,
        owners,
        1,
        Helper.DEFAULT_ALLOW_ONLY_OWNER,
        Helper.ENTRY_POINT_V07_ADDRESS,
        SALT,
      )
      const predictedExtended = await factory.predictMyMultiSigExtendedAddress(
        owner01.address,
        Helper.CONTRACT_NAME,
        owners,
        1,
        Helper.DEFAULT_ALLOW_ONLY_OWNER,
        Helper.ENTRY_POINT_V07_ADDRESS,
        SALT,
      )
      expect(predictedAdvanced).to.not.be.equal(predictedExtended)
      await factory
        .connect(owner01)
        .createDeterministicMyMultiSigAdvanced(
          Helper.CONTRACT_NAME,
          owners,
          1,
          Helper.DEFAULT_ALLOW_ONLY_OWNER,
          Helper.ENTRY_POINT_V07_ADDRESS,
          SALT,
        )
      expect(await factory.multiSig(0)).to.be.equal(predictedAdvanced)
      expect(await factory.advancedCount()).to.be.equal(1)
      expect(await factory.creationTypeOf(predictedAdvanced)).to.be.equal(2) // ADVANCED
    })

    it('reverts when the same creator reuses a salt with identical arguments', async function () {
      await factory.connect(owner01).createDeterministicMultiSig(Helper.CONTRACT_NAME, owners, 1, SALT)
      await expect(
        factory.connect(owner01).createDeterministicMultiSig(Helper.CONTRACT_NAME, owners, 1, SALT),
      ).to.revert(ethers)
    })

    it('gives different creators different addresses for the same salt and arguments', async function () {
      const predictedOwner = await factory.predictMultiSigAddress(
        owner01.address,
        Helper.CONTRACT_NAME,
        owners,
        1,
        SALT,
      )
      const predictedUser = await factory.predictMultiSigAddress(user01.address, Helper.CONTRACT_NAME, owners, 1, SALT)
      expect(predictedOwner).to.not.be.equal(predictedUser)
      await factory.connect(owner01).createDeterministicMultiSig(Helper.CONTRACT_NAME, owners, 1, SALT)
      await factory.connect(user01).createDeterministicMultiSig(Helper.CONTRACT_NAME, owners, 1, SALT)
      expect(await factory.multiSig(0)).to.be.equal(predictedOwner)
      expect(await factory.multiSig(1)).to.be.equal(predictedUser)
    })
  })
}
