import assert from 'node:assert/strict';
import { ethers } from 'hardhat';

async function setup() {
  const [a, b, c, issuer, outsider] = await ethers.getSigners();
  const registry = await ethers.deployContract('IssuerRegistry', [[a.address, b.address, c.address]]);
  await registry.waitForDeployment();
  return { registry, a, b, issuer, outsider };
}

describe('IssuerRegistry', () => {
  it('requires two distinct authorities and emits IssuerAdded', async () => {
    const { registry, a, b, issuer } = await setup();
    await (await registry.connect(a).getFunction('approveIssuer')(issuer.address)).wait();
    assert.equal(await registry.trusted(issuer.address), false);
    await assert.rejects(registry.connect(a).getFunction('approveIssuer')(issuer.address), /Already voted/);
    const receipt = await (await registry.connect(b).getFunction('approveIssuer')(issuer.address)).wait();
    assert.equal(await registry.trusted(issuer.address), true);
    assert.equal(registry.interface.parseLog(receipt!.logs[0])?.name, 'IssuerAdded');
  });

  it('rejects non-authorities and blocks status writes by untrusted issuers', async () => {
    const { registry, issuer, outsider } = await setup();
    await assert.rejects(registry.connect(outsider).getFunction('approveIssuer')(issuer.address), /Not authority/);
    await assert.rejects(registry.connect(outsider).getFunction('approveRemoval')(issuer.address), /Not authority/);
    await assert.rejects(registry.connect(issuer).getFunction('setStatusListCID')('sim-list'), /Not trusted/);
    await assert.rejects(registry.connect(issuer).getFunction('revokeCredentialOnChain')(ethers.ZeroHash), /Not trusted/);
  });

  it('removes trust at two votes and starts re-admission with fresh votes', async () => {
    const { registry, a, b, issuer } = await setup();
    for (const voter of [a, b]) {
      await (await registry.connect(voter).getFunction('approveIssuer')(issuer.address)).wait();
    }
    await (await registry.connect(issuer).getFunction('setStatusListCID')('sim-list')).wait();
    await (await registry.connect(a).getFunction('approveRemoval')(issuer.address)).wait();
    assert.equal(await registry.trusted(issuer.address), true);
    await assert.rejects(registry.connect(a).getFunction('approveRemoval')(issuer.address), /Already voted/);
    const receipt = await (await registry.connect(b).getFunction('approveRemoval')(issuer.address)).wait();
    assert.equal(registry.interface.parseLog(receipt!.logs[0])?.name, 'IssuerRemoved');
    assert.equal(await registry.trusted(issuer.address), false);
    await assert.rejects(registry.connect(issuer).getFunction('setStatusListCID')('sim-new'), /Not trusted/);
    await (await registry.connect(a).getFunction('approveIssuer')(issuer.address)).wait();
    assert.equal(await registry.trusted(issuer.address), false);
    await (await registry.connect(b).getFunction('approveIssuer')(issuer.address)).wait();
    assert.equal(await registry.getStatusListCID(issuer.address), 'sim-list');
  });
});
