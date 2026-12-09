'use strict';

const campactConnection = {ready: false, walletUrl: null, user: null};
let currentPage = 'Dashboard';
let viewVersion = 0;

const API_TIMEOUT_MS = 15000;
const RETRYABLE_STATUS = [502, 503, 504];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Every call has a deadline, so a slow or unreachable server shows a message instead of an endless spinner.
// Only GET requests are retried (once): a POST that timed out may already have been applied, so it is never replayed.
async function campactApi(path, body) {
  const writing = body !== undefined;
  const options = !writing ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-CAMPACT-Request': '1'},
    body: JSON.stringify(body),
  };
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      const response = await fetch('/api/campact/' + path, {...options, signal: controller.signal});
      if (!response.ok) {
        if (!writing && attempt === 0 && RETRYABLE_STATUS.includes(response.status)) { await pause(600); continue; }
        const result = await response.json().catch(() => ({}));
        throw Object.assign(new Error(result.error || 'Could not reach CAMPACT.'), {status: response.status});
      }
      return await response.json();
    } catch (error) {
      if (error.status) throw error;
      if (!writing && attempt === 0) { await pause(600); continue; }
      throw Object.assign(new Error(error.name === 'AbortError'
        ? (writing ? 'CAMPACT is taking too long to respond. Refresh to see whether your change was saved before trying again.'
          : 'CAMPACT is taking too long to respond. Please try again.')
        : 'Could not reach CAMPACT. Check your connection and try again.'), {status: 0});
    } finally {
      clearTimeout(timer);
    }
  }
}

function field(label, name, attributes = {}) {
  return element('label', {}, label, element('input', {name, ...attributes}));
}

function liveError(error, message) {
  if (error.status === 401 && campactConnection.user) {
    campactConnection.user = null;
    showLiveLogin('Student', 'Your session ended. Sign in again.');
  } else {
    message.textContent = error.message;
  }
}

function liveForm(fields, label, action, message, ...alternates) {
  const submit = element('button', {type: 'submit'}, label);
  const submitButtons = [submit, ...alternates.filter(button => button.type === 'submit')];
  return element('form', {class: 'form', onsubmit: async event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget, event.submitter));
    for (const button of submitButtons) button.disabled = true;
    message.textContent = '';
    try {
      await action(values, event.submitter);
    } catch (error) {
      liveError(error, message);
    } finally {
      for (const button of submitButtons) button.disabled = false;
    }
  }}, ...fields, alternates.length ? element('div', {class: 'actions'}, submit, ...alternates) : submit);
}

function showLiveLogin(selected, noticeText = '') {
  const message = element('p', {class: 'live-message', role: 'alert'}, noticeText);
  const form = liveForm([
    field(selected === 'Student' ? 'Student number' : 'Employee ID', 'school_id', {required: true, autocomplete: 'username', maxlength: 80}),
    field('Password', 'password', {type: 'password', required: true, autocomplete: 'current-password'}),
  ], 'Log in', async values => {
    campactConnection.user = await campactApi('login', {...values, role: selected.toLowerCase()});
    openLivePage('Dashboard');
  }, message);
  signInCard(selected, message, form, b('Forgot password', () => showPasswordReset(selected), 'secondary'));
}

function showPasswordReset(selected) {
  const message = element('p', {class: 'live-message', role: 'alert'});
  const form = liveForm([
    field('Reset code', 'code', {required: true, maxlength: 48, autocomplete: 'off', spellcheck: 'false'}),
    field('New password', 'password', {type: 'password', required: true, minlength: 8, maxlength: 72, autocomplete: 'new-password'}),
    field('Confirm password', 'confirm', {type: 'password', required: true, autocomplete: 'new-password'}),
  ], 'Reset password', async ({code, password, confirm}) => {
    if (password !== confirm) throw Error('The passwords do not match.');
    const result = await campactApi('password-reset', {code, password});
    const role = Object.keys(roles).find(name => name.toLowerCase() === result.role);
    showLiveLogin(role, 'Password changed. Sign in with your new password.');
  }, message, b('Back to sign-in', () => showLiveLogin(selected), 'secondary'));
  const contact = selected === 'Admin' ? 'your database operator' : 'your CAMPACT administrator';
  accessScreen('sign-in-screen', element('div', {class: 'login-card'},
    element('h1', {}, 'Reset password'), element('p', {}, 'Enter the one-time reset code from ' + contact + '.'), message, form));
}

function openLivePage(page) {
  currentPage = page;
  renderLive();
}

function liveAction(label, action, message, secondary = false) {
  const button = b(label, async () => {
    button.disabled = true;
    message.textContent = '';
    try { await action(); } catch (error) { liveError(error, message); }
    finally { button.disabled = false; }
  }, secondary ? 'secondary' : '');
  return button;
}

function readable(status) {
  return String(status || '').replaceAll('_', ' ');
}

function credits(amount) {
  return Number(amount).toLocaleString() + ' DC';
}

function listRows(title, rows, renderRow, emptyText = 'No records yet.') {
  return panel(title, rows.length ? element('ul', {class: 'live-list'}, ...rows.map(renderRow)) : empty(emptyText));
}

function newRequestForm(services, categories, user, message) {
  const list = element('select', {name: 'service_id', required: true}, element('option', {value: ''}, 'Choose a service'),
    ...services.map(service => element('option', {value: service.id}, service.name + ' · ' + credits(service.fee_per_copy))));
  const category = element('select', {name: 'ticket_category_id', required: categories.length > 0},
    element('option', {value: ''}, categories.length ? 'Choose a ticket category' : 'No ticket categories available'),
    ...categories.map(item => element('option', {value: item.id}, item.name)));
  const copies = element('input', {type: 'number', name: 'copies', min: 1, max: 20, value: 1, required: true});
  const summary = element('p', {role: 'status'}, 'Choose a service to see its fee and estimated processing time.');
  const updateSummary = () => {
    const service = services.find(item => item.id === Number(list.value));
    if (!service) {
      summary.textContent = 'Choose a service to see its fee and estimated processing time.';
      return;
    }
    const time = service.processing_days === null ? 'Processing time unavailable' : 'Estimated processing: ' + service.processing_days + ' day(s)';
    const cost = copies.validity.valid ? credits(service.fee_per_copy * copies.valueAsNumber) : 'Enter a valid number of copies';
    summary.replaceChildren(element('strong', {}, service.name), document.createElement('br'), cost + ' · ' + time,
      ...(service.description ? [document.createElement('br'), service.description] : []));
  };
  list.addEventListener('change', updateSummary);
  copies.addEventListener('input', updateSummary);
  return element('div', {class: 'student-payment'},
    panel('Request a document', liveForm([
    field('Student number', 'student_number', {readonly: true, value: user.school_id}),
    field('Program', 'program', {readonly: true, value: user.program ?? ''}),
    element('label', {}, 'Document type', list),
    element('label', {}, 'Ticket category', category),
    element('label', {}, 'Copies', copies),
    element('label', {}, 'Purpose', element('textarea', {name: 'description', rows: 3, maxlength: 1500})),
  ], 'Submit request', async values => {
    const request = await campactApi('requests', {service_id: Number(values.service_id), copies: Number(values.copies),
      ticket_category_id: values.ticket_category_id ? Number(values.ticket_category_id) : null, description: values.description});
    openLivePage('My requests');
    document.querySelector('#live-message').textContent = 'Submitted ' + request.request_no + '.';
  }, message, b('Cancel', () => openLivePage('My requests'), 'secondary'))), panel('Request summary', summary));
}

function paymentOption(value, title, description, selected = false) {
  return element('label', {class: 'payment-option'},
    element('input', {type: 'radio', name: 'method', value, checked: selected, required: true}),
    element('span', {}, element('strong', {}, title), element('span', {class: 'muted'}, description)));
}

// Confirms a DemoWallet payment automatically (every 5 s for up to 10 min) so the student does not have to
// press "Check payment" the instant they pay. Stops when the screen changes or the payment is recognised.
function watchDemoPayment(path, version) {
  let busy = false, checks = 0;
  const timer = setInterval(async () => {
    if (version !== viewVersion || ++checks > 120) return clearInterval(timer);
    if (busy) return;
    busy = true;
    try {
      await campactApi(path + '/check-payment', {});
      const latest = await campactApi(path);
      if (version !== viewVersion) return clearInterval(timer);
      if (latest.status !== 'awaiting_payment') {
        clearInterval(timer);
        renderLive(latest, latest.status === 'verifying_payment' ? 'Payment received. Accounting verification is next.' : '');
      }
    } catch (error) {
      if ([401, 404, 409].includes(error.status)) clearInterval(timer);
    } finally {
      busy = false;
    }
  }, 5000);
}

function studentPaymentScreen(request, content, message, version) {
  const payment = request.payment?.verification === 'rejected' ? null : request.payment;
  const backLabel = {'Dashboard': 'Back to dashboard', 'My requests': 'Back to requests', 'Payments': 'Back to payments'}[currentPage];
  const back = (label = backLabel) =>
    b(label, () => openLivePage(currentPage), 'secondary');
  const path = 'requests/' + request.id;
  async function update(action, input, confirmation = '') {
    await campactApi(path + '/' + action, input);
    const latest = await campactApi(path);
    if (version !== viewVersion) return;
    if (action === 'check-payment' && latest.status === 'awaiting_payment') {
      message.textContent = 'Payment is still pending.';
      return;
    }
    renderLive(latest, latest.status === 'verifying_payment' ? confirmation : '');
  }

  const summary = element('p', {class: 'payment-summary'},
    element('span', {}, 'Request ' + request.request_no + ' · ' + request.service_name),
    element('strong', {}, credits(request.total_amount)));
  let title = 'Pay now';
  let controls;
  if (request.status !== 'awaiting_payment') {
    title = 'Payment status';
    controls = element('div', {class: 'payment-instructions'}, requestBadge(request.status), back());
  } else if (!payment) {
    controls = liveForm([
      element('fieldset', {class: 'payment-options'}, element('legend', {}, 'Payment method'),
        paymentOption('demowallet', 'DemoWallet', 'Pay online with demo credits.', true),
        paymentOption('over_the_counter', 'Over the counter', 'Pay in person at the cashier.')),
    ], 'Pay now', values => update('start-payment', values), message, back('Cancel'));
  } else if (payment.method === 'demowallet') {
    title = 'Pay with DemoWallet';
    watchDemoPayment(path, version);
    const code = element('input', {id: 'student-payment-code', readonly: true, value: payment.demowallet_request_code});
    const copy = b('Copy payment code', async () => {
      try {
        await navigator.clipboard.writeText(code.value);
        message.textContent = 'Payment code copied.';
      } catch {
        code.focus();
        code.select();
        message.textContent = 'Copy the selected payment code using your browser.';
      }
    }, 'secondary');
    controls = element('div', {class: 'payment-instructions'},
      element('p', {}, 'Paste this code into Pay request in DemoWallet. After you confirm the payment there, return here and select Check payment.'),
      element('label', {for: 'student-payment-code'}, 'DemoWallet payment code', code),
      element('div', {class: 'actions'}, copy,
        campactConnection.walletUrl ? element('a', {class: 'payment-link', href: campactConnection.walletUrl,
          target: '_blank', rel: 'noopener'}, 'Open DemoWallet') : ''),
      element('div', {class: 'actions'},
        liveAction('Check payment', () => update('check-payment', {}, 'Payment received. Accounting verification is next.'), message),
        back()));
  } else {
    title = 'Over-the-counter payment';
    controls = element('div', {class: 'payment-instructions'},
      element('p', {}, 'Bring the request number above to the cashier. Accounting will record and verify your payment.'),
      back());
  }

  const returned = request.exception?.action === 'returned_to_student' ? request.exception.reason : null;
  const details = panel(title, summary, returned ? element('p', {class: 'notice'}, 'Returned by Registrar: ' + returned) : '', controls);
  const steps = panel('What happens next', element('ol', {class: 'payment-steps'},
    element('li', {}, 'CAMPACT records your payment.'),
    element('li', {}, 'Accounting verifies the payment.'),
    element('li', {}, 'Registrar processes your document request.')));
  content.append(element('div', {class: 'student-payment'}, details, steps));
  const heading = details.querySelector('h2');
  heading.setAttribute('tabindex', '-1');
  heading.focus();
}

function requestActions(request, role, message, refresh) {
  const actions = [];
  const route = action => 'requests/' + request.id + '/' + action;
  const send = async (action, input = {}) => { await campactApi(route(action), input); await refresh(); };
  const payment = request.payment;
  const review = request.exception;
  const escalated = request.status === 'on_hold' && review?.status === 'open'
    && review.action === 'escalated_to_accounting' && review.payment_id === payment?.id;
  if (role === 'accounting' && payment && (escalated || (payment.verification !== 'rejected'
    && ['awaiting_payment', 'verifying_payment'].includes(request.status)))) {
    const counter = payment.method === 'over_the_counter' && payment.gateway === 'pending';
    const fields = [field('Official receipt number (optional)', 'receipt_no', {maxlength: 80, placeholder: 'Leave blank to generate a number'})];
    if (counter) fields.unshift(field('Counter receipt reference', 'counter_ref', {required: true, maxlength: 120}));
    actions.push(liveForm(fields, counter ? 'Record and verify payment' : 'Verify payment',
      values => send('verify-payment', values), message));
    if (escalated || payment.method === 'over_the_counter' || payment.gateway === 'paid') {
      actions.push(liveForm([element('label', {}, 'Remarks (required to reject)',
        element('textarea', {name: 'remarks', required: true, maxlength: 1500, rows: 3}))],
      'Reject', ({remarks}) => send('reject-payment', {payment_id: Number(payment.id), remarks}), message));
    }
  }
  if (role === 'student' && request.status === 'incomplete' && payment?.gateway === 'paid'
    && payment.verification === 'rejected' && review?.action === 'returned_to_student' && review.payment_id === payment.id) {
    actions.push(element('p', {}, 'Your original DemoWallet payment is still recorded. You can ask Accounting to review it again.'));
    actions.push(liveAction('Request another review', () => send('review-returned-payment'), message));
  }
  if (role === 'student' && request.status === 'incomplete' && review?.action === 'returned_to_student' && review.payment_id === null) {
    actions.push(liveForm([element('label', {}, 'Correction details',
      element('textarea', {name: 'note', maxlength: 1500, rows: 3, required: true}))],
    'Send correction to Registrar', values => send('resubmit-correction', values), message));
  }
  if (role === 'registrar' && ['awaiting_payment', 'verifying_payment', 'processing', 'ready_for_release'].includes(request.status)) {
    const correction = liveForm([
      element('label', {}, 'Exception type', element('select', {name: 'type'},
        element('option', {value: 'incomplete_request'}, 'Incomplete request'),
        element('option', {value: 'correction_requested'}, 'Correction requested'))),
      element('label', {}, 'Reason', element('textarea', {name: 'reason', maxlength: 1500, rows: 3, required: true})),
    ], 'Open case', values => send('open-correction', values), message);
    actions.push(element('details', {}, element('summary', {}, 'Open a correction case'), correction));
  }
  if (role === 'registrar' && request.status === 'processing') {
    for (const step of request.steps) {
      if (step.completed_at) actions.push(element('p', {}, 'Completed · ' + step.label));
      else actions.push(liveAction('Complete · ' + step.label, () => send('step', {step_id: Number(step.id)}), message, true));
    }
    actions.push(liveAction('Mark ready for release', () => send('ready'), message));
  }
  if (role === 'registrar' && request.status === 'ready_for_release') {
    actions.push(liveForm([
      field('Received by', 'received_by', {required: true, maxlength: 150}),
      element('label', {class: 'check-line'},
        element('input', {type: 'checkbox', name: 'id_checked', required: true}), 'I checked the ID presented at pickup'),
    ], 'Release document', values => send('release', {...values, id_checked: values.id_checked === 'on'}), message));
  }
  return actions;
}

function paymentSummary(request) {
  if (request.total_amount === 0) return 'No fee';
  if (request.verification === 'verified' && request.gateway === 'paid') return 'Verified';
  return request.gateway && request.gateway !== 'pending' ? readable(request.gateway) : 'Unpaid';
}

function requestBadge(status) {
  const label = status === 'verifying_payment' ? 'Verifying' : readable(status);
  return element('span', {class: 'status-chip status-' + status}, label);
}

function transactionStatus(request) {
  if (request.verification === 'rejected' || request.verification === 'verified') return request.verification;
  return request.gateway === 'paid' ? 'verifying_payment' : request.gateway === 'pending' ? 'awaiting_payment' : 'none';
}

function requestList(title, rows, target, message, {role, history = false}) {
  const drawer = element('div');
  const summaries = new Map();
  let detailVersion = 0;
  const open = async (id, focus = false) => {
    const version = ++detailVersion;
    const request = await campactApi((history ? 'payment-history/' : 'requests/') + id);
    if (version !== detailVersion) return;
    if (role === 'student' && request.status === 'awaiting_payment') {
      if (drawer.isConnected) renderLive(request);
      return;
    }
    const status = readable(request.status) + ' · ' + credits(request.total_amount);
    const payment = request.payment;
    const escalated = request.status === 'on_hold' && payment?.verification === 'rejected'
      && request.exception?.action === 'escalated_to_accounting';
    summaries.get(id)({...request, escalated, gateway: payment?.gateway, verification: payment?.verification});
    const body = [element('p', {}, request.service_name + ' · ' + status)];
    if (!history && request.hold_reason) body.push(element('p', {}, request.hold_reason));
    body.push(element('ol', {class: 'request-tracker', 'aria-label': 'Request progress'},
      ...Object.entries(request.tracker).map(([step, done]) => element('li', {}, readable(step) + (done ? ' · Complete' : ' · Pending')))));
    if (payment) {
      body.push(element('p', {}, (payment.method === 'demowallet' ? 'DemoWallet' : readable(payment.method)) + ' · ' + payment.txn_no));
      body.push(element('p', {}, 'Payment status: ' + readable(payment.gateway)));
      body.push(element('p', {}, 'Accounting verification: ' + readable(payment.verification)));
      if (payment.demowallet_reference) body.push(element('p', {}, 'DemoWallet reference: ' + payment.demowallet_reference));
      if (payment.reject_remarks) body.push(element('p', {}, 'Rejection remarks: ' + payment.reject_remarks));
    }
    if (!history && request.exception?.reason) body.push(element('p', {}, 'Case review reason: ' + request.exception.reason));
    if (!history && request.status_history?.length) {
      body.push(element('section', {}, element('h3', {}, 'Status history'),
        element('ol', {class: 'request-tracker'}, ...request.status_history.map(item => element('li', {},
          new Date(item.changed_at).toLocaleString() + ' · ' + (item.changed_by || 'System') + ' · ' +
          (item.old_status ? readable(item.old_status) + ' → ' : '') + readable(item.new_status))))));
    }
    if (payment?.or_no) body.push(element('p', {}, 'Official receipt ' + payment.or_no));
    if (request.release) {
      body.push(element('p', {}, element('strong', {}, 'Received by '), request.release.received_by));
      body.push(element('p', {}, 'Released on ' + new Date(request.release.released_at).toLocaleString()));
    }
    if (!history) body.push(...requestActions(request, role, message, () => open(id, true)));
    const details = panel(request.request_no, element('div', {class: 'request-details'}, ...body));
    details.setAttribute('tabindex', '-1');
    drawer.replaceChildren(details);
    if (focus) details.focus();
  };
  if (!rows.length) {
    target.append(panel(title, empty('No requests to show.')));
    return;
  }
  const columns = [['ref', 'Ref'], ['document', 'Document'], ['date', 'Date'],
    ['payment', history ? 'Gateway status' : 'Payment'], ['status', history ? 'Accounting verification' : 'Status'], ['action', 'Action']];
  const body = rows.map(request => {
    const status = element('td', {class: 'request-status'});
    const payment = element('td', {class: 'request-payment'});
    const id = history ? request.payment_id : request.id;
    const action = liveAction('View', () => open(id, true), message, true);
    const update = item => {
      status.replaceChildren(requestBadge(history ? transactionStatus(item) : item.escalated ? 'escalated' : item.status));
      if (history && item.gateway) {
        payment.replaceChildren(element('span', {class: 'mobile-gateway-label'}, 'Gateway: '), readable(item.gateway));
      } else payment.textContent = paymentSummary(item);
      const label = role === 'student' && item.status === 'awaiting_payment' ? 'Pay now' : 'View';
      action.textContent = label;
      action.className = label === 'Pay now' ? '' : 'secondary';
      action.setAttribute('aria-label', label + ' ' + (history ? request.txn_no : item.request_no));
    };
    summaries.set(id, update);
    update(request);
    return element('tr', {role: 'row'},
      element('td', {class: 'request-ref'}, history ? request.txn_no : request.request_no,
        history ? element('small', {}, request.request_no) : ''),
      element('td', {class: 'request-document'}, request.service_name,
        request.student_name ? element('small', {}, request.student_name) : ''),
      element('td', {class: 'request-date'}, new Date(request.created_at).toLocaleDateString(undefined,
        {year: 'numeric', month: 'short', day: 'numeric'})),
      payment, status, element('td', {class: 'request-action'}, action));
  });
  target.append(panel(title, element('table', {class: history ? 'request-table payment-history' : 'request-table', role: 'table', 'aria-label': title},
    element('thead', {role: 'rowgroup'}, element('tr', {role: 'row'}, ...columns.map(([name, label]) =>
      element('th', {scope: 'col', class: 'request-' + name}, label)))),
    element('tbody', {role: 'rowgroup'}, ...body))), drawer);
}

function exceptionReview(initialCases, content, message, {accounting = false} = {}) {
  const queue = element('div');
  const detail = element('div');

  function showCase(item) {
    const state = item.action === 'escalated_to_accounting' ? 'Escalated to Accounting' : readable(item.status);
    const body = [element('p', {}, item.student_name + ' · ' + item.service_name),
      element('p', {}, readable(item.type) + ' · ' + state)];
    if (item.txn_no) body.push(element('p', {}, item.txn_no + ' · Payment ' + readable(item.gateway)));
    if (item.reject_remarks) body.push(element('p', {}, 'Accounting remarks: ' + item.reject_remarks));
    if (item.reason) body.push(element('p', {}, 'Review reason: ' + item.reason));
    const canReview = accounting ? item.action === 'escalated_to_accounting' : !item.action;
    if (item.status === 'open' && canReview) {
      const extra = accounting ? [] : [element('button', {type: 'submit', class: 'secondary', value: 'escalate'}, 'Escalate to Accounting')];
      if (!accounting && item.payment_id === null) extra.push(element('button', {type: 'submit', class: 'secondary', value: 'resolve'}, 'Resolve correction'));
      body.push(liveForm([element('label', {}, 'Reason (required)',
        element('textarea', {name: 'reason', maxlength: 1500, rows: 3, required: true}))],
      accounting ? 'Refer back to Registrar' : 'Return to student', async ({reason}, submitter) => {
        const action = accounting ? 'refer-back' : submitter?.value || 'return';
        await campactApi('exceptions/' + item.id + '/' + action, {reason});
        let cases = await campactApi('exceptions');
        if (accounting) cases = cases.filter(row => row.payment_id === null);
        renderQueue(cases);
        if (accounting) detail.replaceChildren();
        else showCase(cases.find(row => row.id === item.id));
        message.textContent = {escalate: 'Case escalated to Accounting.', return: 'Case returned to the student.',
          resolve: 'Correction resolved.', 'refer-back': 'Correction referred to the Registrar.'}[action];
      }, message, ...extra));
    }
    const panelNode = panel('Review ' + item.request_no, element('div', {class: 'request-details'}, ...body));
    panelNode.setAttribute('tabindex', '-1');
    detail.replaceChildren(panelNode);
    panelNode.focus();
  }

  function renderQueue(cases) {
    queue.replaceChildren(listRows(accounting ? 'Corrections escalated by Registrar' : 'Exceptions queue', cases, item => element('li', {},
      element('div', {}, element('strong', {}, item.request_no), element('p', {}, readable(item.type) + ' · ' + item.student_name)),
      element('div', {class: 'actions'}, requestBadge(item.action === 'escalated_to_accounting' ? 'escalated' : item.status),
        element('button', {type: 'button', class: 'secondary', 'aria-label': 'Review ' + item.request_no,
          onclick: () => showCase(item)}, 'Review'))), 'No exceptions to review.'));
  }

  renderQueue(initialCases);
  content.append(element('div', {class: 'dashboard-grid exception-review'}, queue, detail));
}

function userForm(message, target) {
  const options = Object.keys(roles).map(role => element('option', {value: role.toLowerCase()}, role));
  return liveForm([
    field('School ID', 'school_id', {required: true, maxlength: 80}),
    field('Display name', 'full_name', {required: true, maxlength: 120}),
    element('label', {}, 'Role', element('select', {name: 'role'}, ...options)),
    field('Program (student accounts)', 'program', {maxlength: 120}),
    field('Initial password', 'password', {type: 'password', required: true, minlength: 8, maxlength: 72, autocomplete: 'new-password'}),
  ], 'Create user', async values => {
    await campactApi('users', values);
    const users = await campactApi('users');
    target.replaceChildren(userList(users, message, target));
    message.textContent = 'Account created.';
  }, message);
}

function userList(users, message, target) {
  const reset = element('div', {class: 'reset-result', role: 'status'});
  const list = listRows('Users', users, user => {
    const title = user.full_name + ' · ' + user.school_id + ' · ' + user.role + ' · ' + user.status;
    if (user.role === 'admin') return element('li', {}, title);
    const activate = user.status !== 'active';
    const toggle = liveAction(activate ? 'Activate' : 'Deactivate', async () => {
      await campactApi('users/' + user.id + '/status', {status: activate ? 'active' : 'deactivated'});
      target.replaceChildren(userList(await campactApi('users'), message, target));
    }, message, true);
    const issue = user.status === 'active' ? liveAction('Issue reset code', async () => {
      const result = await campactApi('users/' + user.id + '/password-reset', {});
      reset.replaceChildren(element('p', {}, 'Reset for ' + user.school_id + ' · Expires in ' + result.expires_in_minutes + ' minutes.'),
        field('One-time reset code', 'reset_code', {readonly: true, value: result.code}),
        b('Hide code', () => reset.replaceChildren(), 'secondary'));
    }, message, true) : '';
    return element('li', {}, element('span', {}, title), element('div', {class: 'actions'}, toggle, issue));
  });
  list.append(reset);
  return list;
}

function permissionEditor(rows, message) {
  const choices = element('div', {class: 'form'});
  const role = element('select', {name: 'role'}, ...[...new Set(rows.map(row => row.role))]
    .map(key => element('option', {value: key}, readable(key))));
  function showPermissions() {
    choices.replaceChildren(...rows.filter(row => row.role === role.value).map(row => element('label', {class: 'check-line'},
      element('input', {type: 'checkbox', name: row.permission, checked: row.granted, disabled: !row.editable}),
      readable(row.permission))));
  }
  role.addEventListener('change', showPermissions);
  showPermissions();
  return panel('Role permissions', liveForm([element('label', {}, 'Role', role), choices],
    'Save permissions', async values => {
      const permissions = Object.fromEntries(rows.filter(row => row.role === values.role && row.editable)
        .map(row => [row.permission, values[row.permission] === 'on']));
      rows = await campactApi('role-permissions', {role: values.role, permissions});
      showPermissions();
      message.textContent = 'Role permissions saved.';
    }, message));
}

function monitoredPayments(rows, user, content, message) {
  const target = element('div');
  const reference = element('input', {type: 'search', placeholder: 'Transaction or request number'});
  const from = element('input', {type: 'date'});
  const to = element('input', {type: 'date'});
  const dateHint = element('p', {class: 'muted', role: 'status'});
  function filter() {
    const term = reference.value.trim().toLowerCase();
    const invalid = from.value && to.value && from.value > to.value;
    dateHint.textContent = invalid ? 'Choose an end date on or after the start date.' : '';
    const matches = invalid ? [] : rows.filter(row => {
      const timestamp = new Date(row.created_at);
      const date = new Date(timestamp.getTime() - timestamp.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      return (!term || [row.txn_no, row.request_no].some(id => id.toLowerCase().includes(term)))
        && (!from.value || date >= from.value) && (!to.value || date <= to.value);
    });
    target.replaceChildren();
    requestList('History', matches, target, message, {role: user.role, history: true});
  }
  for (const input of [reference, from, to]) input.addEventListener('input', filter);
  filter();
  content.append(panel('Filter transactions', element('div', {class: 'transaction-filters'},
    element('label', {}, 'Reference', reference), element('label', {}, 'From', from), element('label', {}, 'To', to)), dateHint), target);
}

function auditSection(rows, message) {
  const audit = listRows('Audit logs', rows, row => element('li', {},
    element('div', {}, element('strong', {}, readable(row.action) + ' · ' + (row.record || '—')),
      element('p', {}, row.actor + ' · ' + row.role + ' · ' + new Date(row.occurred_at).toLocaleString()),
      element('p', {}, [row.change_from, row.change_to].filter(Boolean).map(readable).join(' → ')),
      row.reason ? element('p', {}, row.reason) : '')));
  audit.append(liveAction('Export audit CSV', async () => {
    const all = await campactApi('audit/export');
    const labels = ['Time', 'User', 'Role', 'Action', 'Record', 'From', 'To', 'Reason'];
    const cell = value => {
      const text = String(value ?? '');
      const safe = /^\s*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
      return '"' + safe.replaceAll('"', '""') + '"';
    };
    const csv = [labels, ...all.map(row => [row.occurred_at, row.actor, row.role, row.action, row.record,
      row.change_from, row.change_to, row.reason])].map(row => row.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'}));
    element('a', {href: url, download: 'campact-audit.csv'}).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, message, true));
  return audit;
}

function volumeChart(rows) {
  const max = Math.max(1, ...rows.flatMap(row => [row.submitted, row.released]));
  return panel('Weekly request volume', element('ul', {class: 'volume-chart'}, ...rows.map(row => {
    const label = new Date(row.start_date + 'T00:00:00').toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
    const bars = [['New', row.submitted], ['Released', row.released]].map(([name, value]) =>
      element('div', {}, element('span', {}, name + ' · ' + value),
        element('meter', {class: name.toLowerCase(), min: 0, max, value, 'aria-label': name + ' requests'})));
    return element('li', {}, element('strong', {}, label), ...bars);
  })));
}

function announcementList(rows, message, reload) {
  return listRows('Announcements', rows, row => {
    const notice = element('div', {class: 'announcement'},
      element('strong', {}, row.title), element('p', {}, row.body));
    if (!reload) return element('li', {}, notice);
    const audience = Object.keys(roles).find(role => role.toLowerCase() === row.audience) || 'Everyone';
    notice.append(element('p', {}, audience + (row.is_active ? ' · Published' : ' · Archived')));
    return row.is_active ? element('li', {}, notice, liveAction('Archive', async () => {
      await campactApi('announcements/' + row.id + '/archive', {});
      await reload();
      message.textContent = 'Announcement archived.';
    }, message, true)) : element('li', {}, notice);
  }, 'No announcements yet.');
}

function announcementManagement(rows, message) {
  const list = element('div');
  const reload = async () => list.replaceChildren(announcementList(await campactApi('announcements'), message, reload));
  const audiences = Object.keys(roles).map(role => element('option', {value: role.toLowerCase()}, role));
  const form = liveForm([
    field('Title', 'title', {required: true, maxlength: 120}),
    element('label', {}, 'Message', element('textarea', {name: 'body', rows: 4, required: true, maxlength: 2000})),
    element('label', {}, 'Audience', element('select', {name: 'audience'},
      element('option', {value: ''}, 'Everyone'), ...audiences)),
  ], 'Publish announcement', async values => {
    await campactApi('announcements', values);
    form.reset();
    await reload();
    message.textContent = 'Announcement published.';
  }, message);
  list.append(announcementList(rows, message, reload));
  return [panel('Publish an announcement', form), list];
}

function integrationList(rows) {
  return listRows('Integration status', rows, row => element('li', {}, row.name + ' · ' + row.status));
}

function requestBreakdown(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(row.status, (counts.get(row.status) || 0) + 1);
  return listRows('Requests by status', [...counts], ([status, count]) =>
    element('li', {}, requestBadge(status), element('strong', {}, String(count))), 'No requests yet.');
}

async function loadLivePage(page, config, user, content, message, version) {
  const ready = () => version === viewVersion;
  if (page === 'New request') {
    const [services, categories] = await Promise.all([campactApi('services'), campactApi('ticket-categories')]);
    if (ready()) content.append(newRequestForm(services, categories, user, message));
  } else if (page === 'User management') {
    const [users, permissions] = await Promise.all([campactApi('users'), campactApi('role-permissions')]);
    if (!ready()) return;
    const list = element('div');
    list.append(userList(users, message, list));
    content.append(panel('Create account', userForm(message, list)), list, permissionEditor(permissions, message));
  } else if (page === 'Announcements') {
    const rows = await campactApi('announcements');
    if (ready()) content.append(...announcementManagement(rows, message));
  } else if (page === 'Integration status') {
    const rows = await campactApi('integration');
    if (ready()) content.append(integrationList(rows));
  } else if (page === 'Audit logs') {
    const rows = await campactApi('audit');
    if (ready()) content.append(auditSection(rows, message));
  } else if (page === 'Exceptions') {
    const cases = await campactApi('exceptions');
    if (ready()) exceptionReview(cases, content, message);
  } else if (page === 'Transaction history' || page === 'Transaction monitoring') {
    const payments = await campactApi('payment-history');
    if (!ready()) return;
    if (page === 'Transaction monitoring') monitoredPayments(payments, user, content, message);
    else requestList('History', payments, content, message, {role: user.role, history: true});
  } else {
    const dashboard = page === 'Dashboard';
    const admin = user.role === 'admin';
    const [rows, stats, updates, escalatedCases, volume] = await Promise.all([
      campactApi('requests'),
      dashboard ? campactApi('dashboard') : null,
      dashboard ? campactApi(admin ? 'integration' : 'announcements') : null,
      page === 'Verify payments' ? campactApi('exceptions') : null,
      dashboard && admin ? campactApi('request-volume') : null,
    ]);
    if (!ready()) return;
    if (stats) content.append(dashboardStats(config.stats, stats));
    if (dashboard && admin) {
      content.append(element('div', {class: 'dashboard-grid'}, volumeChart(volume), requestBreakdown(rows)), integrationList(updates));
      return;
    }
    const visible = rows.filter(request => {
      if (page === 'Verify payments') return request.escalated || request.status === 'verifying_payment'
        || (request.method === 'over_the_counter' && request.status === 'awaiting_payment' && request.verification !== 'rejected');
      if (page === 'Payments' || (dashboard && user.role === 'accounting')) return request.total_amount > 0;
      if (user.role === 'registrar' && page === 'Processing') return request.status === 'processing';
      if (user.role === 'registrar' && page === 'Release') return ['ready_for_release', 'released'].includes(request.status);
      if (dashboard && user.role === 'registrar') return !['released', 'cancelled'].includes(request.status);
      return true;
    });
    const titles = {student: 'My recent requests', accounting: 'Payments', registrar: 'Needs action'};
    const title = dashboard ? titles[user.role] : page === 'My requests' ? 'All requests' : page;
    if (dashboard) {
      const primary = element('div', {class: 'dashboard-primary'});
      const supplemental = user.role === 'registrar' ? [
        panel('Release today', element('p', {}, stats[3] + ' ready for pickup.'), b('Open release queue', () => openLivePage('Release'), 'secondary')),
        announcementList(updates),
      ] : [announcementList(updates)];
      content.append(element('div', {class: 'dashboard-grid'}, primary, element('div', {}, ...supplemental)));
      requestList(title, visible.slice(0, 5), primary, message, {role: user.role});
    } else {
      requestList(title, visible, content, message, {role: user.role});
      const corrections = escalatedCases?.filter(item => item.payment_id === null) ?? [];
      if (corrections.length) exceptionReview(corrections, content, message, {accounting: true});
    }
  }
}

function renderLive(studentPayment = null, statusText = '') {
  const user = campactConnection.user;
  const role = Object.keys(roles).find(name => name.toLowerCase() === user.role);
  const config = roles[role];
  const message = element('p', {id: 'live-message', class: 'live-message', role: 'status'}, statusText);
  const content = element('div', {class: 'content'}, message);
  const exit = liveAction('Sign out', async () => {
    await campactApi('logout', {});
    campactConnection.user = null;
    ++viewVersion;
    welcome();
  }, message, true);
  dashboardShell({
    config, page: studentPayment ? 'Payments' : currentPage, identity: user.full_name, navigate: openLivePage,
    exit, content, subtitle: studentPayment ? 'Pay for your document request.' : currentPage === 'Dashboard' ? config.subtitle : ({
      'My requests': 'See your request status from submission to release.',
      'Exceptions': 'Review requests that need a correction or a payment decision.',
      'Transaction history': 'Review transactions and verification status.',
      'Transaction monitoring': 'Review transactions and verification status.',
    })[currentPage],
  });
  const version = ++viewVersion;
  if (studentPayment) {
    studentPaymentScreen(studentPayment, content, message, version);
    return;
  }
  loadLivePage(currentPage, config, user, content, message, version).catch(error => {
    if (version === viewVersion) liveError(error, message);
  });
}

(async () => {
  try {
    const health = await campactApi('health');
    campactConnection.ready = health.status === 'ok';
    campactConnection.walletUrl = health.demowallet_url;
    if (campactConnection.ready) welcome();
    campactConnection.user = await campactApi('me');
    openLivePage('Dashboard');
  } catch (error) {
    if (campactConnection.ready && error.status !== 401) showLiveLogin('Student', error.message);
  }
})();
