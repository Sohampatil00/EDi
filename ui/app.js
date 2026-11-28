'use strict';

const byId = id => document.getElementById(id);
const stages = [...document.querySelectorAll('[data-stage]')];
const panels = [...document.querySelectorAll('[data-panel]')];
const actions = [...document.querySelectorAll('[data-action]')];
const boxes = [...document.querySelectorAll('#disclosure input')];
const fieldLabels = { id: 'Student DID', degree: 'Degree', branch: 'Branch', graduationYear: 'Graduation year', cgpa: 'CGPA' };
let stage = 0;
let state;
let working = false;

function showReceipt(check) {
  byId('receipt-empty').hidden = Boolean(check);
  byId('receipt-result').hidden = !check;
  byId('revealed').replaceChildren();
  if (!check) return;

  const { scenario, result } = check;
  byId('scenario').textContent = scenario;
  byId('reason').textContent = result.reason;
  byId('reason').className = 'status-tag ' + (result.valid ? 'good' : 'bad');
  for (const [field, value] of Object.entries(result.revealedClaims)) {
    const row = document.createElement('div');
    const key = document.createElement('dt');
    const description = document.createElement('dd');
    key.textContent = fieldLabels[field] ?? field;
    description.textContent = value;
    row.append(key, description);
    byId('revealed').append(row);
  }
}

function render() {
  if (!state) return;
  const { trusted, votes, issued, presented, revoked } = state;
  const actionAllowed = {
    reset: true,
    approve: !trusted,
    issue: trusted && !issued,
    verify: issued,
    tamper: presented,
    untrusted: presented,
    replay: presented,
    revoke: presented && !revoked,
  };
  for (const button of actions) button.disabled = working || !actionAllowed[button.dataset.action];
  for (const box of boxes) box.disabled = working;
  stages.forEach((button, index) => {
    button.disabled = working || (index === 1 && !trusted) || (index === 2 && !issued);
    button.classList.toggle('active', index === stage);
    if (index === stage) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
    panels[index].hidden = index !== stage;
  });

  byId('network-label').textContent = 'Hardhat local network';
  byId('network-label').parentElement.classList.add('live');
  byId('registry-address').textContent = state.registryAddress;
  byId('registry-address').title = state.registryAddress;
  byId('issuer-did').textContent = state.issuerDid;
  byId('holder-did').textContent = state.holderDid;
  byId('trust').textContent = trusted ? 'Trusted' : 'Pending';
  byId('trust').classList.toggle('good', trusted);
  byId('approvals').textContent = votes + ' / 2';
  byId('vote-count').textContent = trusted ? 'Approval threshold met' : votes + ' of 2 approvals required';
  document.querySelector('[data-action="approve"]').firstChild.textContent =
    trusted ? 'Issuer approved ' : votes ? 'Approve as Authority B ' : 'Approve as Authority A ';
  document.querySelectorAll('[data-vote-status]').forEach((tag, index) => {
    tag.textContent = index < votes ? 'Approved' : trusted ? 'Not needed' : 'Pending';
    tag.classList.toggle('good', index < votes);
  });
  document.querySelector('[data-action="issue"]').firstChild.textContent = issued ? 'Credential issued ' : 'Issue credential ';
  byId('credential-state').textContent = revoked ? 'Revoked' : issued ? 'Issued' : 'Not issued';
  byId('cid').textContent = state.cid || '—';
  byId('scenario-help').textContent = presented ? 'Run a case and see its result in the verifier receipt.' : 'Verify a presentation to try these checks.';
  showReceipt(state.lastCheck);
}

function showError(message) {
  byId('error').textContent = message;
  byId('error').hidden = !message;
}

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function focusStage() {
  panels[stage].querySelector('h2').focus({ preventScroll: true });
}

for (const button of stages) {
  button.addEventListener('click', () => {
    stage = Number(button.dataset.stage);
    render();
    focusStage();
  });
}

for (const button of actions) {
  button.addEventListener('click', async () => {
    if (working) return;
    const action = button.dataset.action;
    const before = stage;
    working = true;
    showError('');
    render();
    try {
      const fields = boxes.filter(box => box.checked).map(box => box.value);
      state = await request('/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, fields }),
      });
      if (action === 'approve' && state.trusted) stage = 1;
      if (action === 'issue') stage = 2;
      if (action === 'reset') {
        stage = 0;
        for (const box of boxes) box.checked = box.defaultChecked;
      }
    } catch (error) {
      showError(error.message);
    } finally {
      working = false;
      render();
      if (before !== stage) focusStage();
      else if (!button.disabled) button.focus({ preventScroll: true });
      else if (action === 'revoke') byId('receipt-title').focus({ preventScroll: true });
    }
  });
}

request('/api/state').then(data => {
  state = data;
  stage = state.issued ? 2 : state.trusted ? 1 : 0;
  render();
}).catch(error => showError('Could not connect to the demo server. ' + error.message));
