// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import './abstracts/MyMultiSigFactorable.sol';

/// @title MyMultiSigFactory
/// @notice The immutable wallet factory. It is a plain contract: it is not
///         upgradeable, it sits behind no proxy and has no admin, owner or
///         initializer. Its code and the three deployer addresses it uses
///         cannot change after deployment. Bundles the factory bookkeeping
///         from `MyMultiSigFactorable`.
///
/// @dev    All three wallet deployers are stored as immutables on
///         `MyMultiSigFactorable`; the factory itself holds no wallet
///         creation bytecode.
contract MyMultiSigFactory is MyMultiSigFactorable {
  constructor(
    address myMultiSigDeployer_,
    address myMultiSigExtendedDeployer_,
    address myMultiSigAdvancedDeployer_
  )
    MyMultiSigFactorable(
      myMultiSigDeployer_,
      myMultiSigExtendedDeployer_,
      myMultiSigAdvancedDeployer_
    )
  {}
}
