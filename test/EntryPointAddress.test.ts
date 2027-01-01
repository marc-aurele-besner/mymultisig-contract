import { expect } from 'chai'

import constants from '../constants'
import extendedConstants from '../constants/extended'

// https://github.com/eth-infinitism/account-abstraction/releases/tag/v0.7.0
const CANONICAL_ENTRY_POINT_V07 = '0x0000000071727De22E5E9d8BAf0edAc6f37da032'

describe('ENTRY_POINT_V07_ADDRESS', function () {
  it('is the same in both constants files', function () {
    expect(constants.ENTRY_POINT_V07_ADDRESS).to.equal(extendedConstants.ENTRY_POINT_V07_ADDRESS)
  })

  it('is the canonical EntryPoint v0.7 address', function () {
    for (const { ENTRY_POINT_V07_ADDRESS } of [constants, extendedConstants])
      expect(ENTRY_POINT_V07_ADDRESS).to.equal(CANONICAL_ENTRY_POINT_V07.toLowerCase())
  })
})
