import '@nomicfoundation/hardhat-ethers';
import { HardhatUserConfig, subtask } from 'hardhat/config';
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from 'hardhat/builtin-tasks/task-names';

// Use the pinned npm compiler so the panel run needs no Solidity download.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD).setAction(async ({ solcVersion }) => ({
  compilerPath: require.resolve('solc/soljson.js'),
  isSolcJs: true,
  version: solcVersion,
  longVersion: require('solc').version(),
}));

const config: HardhatUserConfig = {
  solidity: '0.8.20',
  networks: { hardhat: { chainId: 31337 } },
};
export default config;
