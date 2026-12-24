// The Pro page: what the plan gives, paying for it, and the result of a payment.
// Uses authFetch, showToast, switchView and formatting helpers from app.js.

let proPlan = null;       // Last answer from /api/pro
let awaitedPayment = null; // Id of a payment that has no result yet
let paymentNote = '';

async function loadPro() {
    try {
        const res = await authFetch('/api/pro');
        if (!res || !res.ok) return;
        proPlan = await res.json();
    } catch {
        return; // Offline: keep what is on screen
    }
    document.getElementById('nav-pro').classList.toggle('hidden', !proPlan.available && !proPlan.pro);
    renderPro();
}

function clearPro() {
    proPlan = null;
    awaitedPayment = null;
    paymentNote = '';
    document.getElementById('nav-pro').classList.add('hidden');
    document.getElementById('pro-content').innerHTML = '';
    if (state.currentView === 'pro') switchView('library');
}

// Shows the Pro page if the server refused something because of a free limit
function offerPro(answer) {
    if (answer.code !== 'pro_required') return false;
    showToast(answer.error, 'info');
    closeAddToPlaylistModal();
    loadPro();
    switchView('pro');
    return true;
}

function limitRows({ freeLimits, used, pro }) {
    return Object.entries(freeLimits)
        .filter(([, limit]) => limit !== null)
        .map(([kind, limit]) => `
            <li>
                <strong>Unlimited ${kind}</strong>
                <span>${pro ? `You have ${used[kind]}` : `You have ${used[kind]} of the ${limit} on a free account`}</span>
            </li>`)
        .join('');
}

function renderPro() {
    const el = document.getElementById('pro-content');
    const plan = proPlan;
    if (!plan) return;

    const until = plan.proUntil && new Date(plan.proUntil).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
    const parts = [];
    if (paymentNote) parts.push(`<p class="pro-note" role="status">${escapeHtml(paymentNote)}</p>`);
    if (plan.pro) parts.push(`<p class="pro-status">You have Pro${until ? ` until ${until}` : ''}.</p>`);
    if (plan.available) {
        parts.push(`<ul class="pro-features">${limitRows(plan)}</ul>`);
        // Accounts that always have Pro have nothing to buy
        if (!plan.pro || until) {
            parts.push(`
                <p class="pro-price">PKR ${plan.price.toLocaleString()} <span>for ${plan.days} days</span></p>
                <p class="pro-small">You pay once. It does not renew by itself.${plan.pro ? ` Paying now adds ${plan.days} days to the time you have left.` : ''}</p>
                ${plan.test ? '<p class="pro-small pro-test">Test mode: no real money is taken.</p>' : ''}
                ${plan.methods.map(m => `<button class="primary-btn" data-method="${escapeHtml(m.id)}">${plan.pro ? 'Extend' : 'Pay'} with ${escapeHtml(m.name)}</button>`).join('')}`);
        }
    }
    el.innerHTML = parts.join('');
    el.querySelectorAll('[data-method]').forEach(btn => btn.addEventListener('click', () => startPayment(btn)));
}

async function startPayment(btn) {
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Opening payment page...';
    try {
        const res = await authFetch('/api/pro/checkout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ method: btn.dataset.method })
        });
        if (!res) return;
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not start the payment');

        // The payment page only accepts a form sent by the browser itself
        awaitedPayment = data.paymentId;
        const form = document.createElement('form');
        form.method = 'post';
        form.action = data.url;
        for (const [name, value] of Object.entries(data.fields)) {
            const input = document.createElement('input');
            input.type = 'hidden';
            input.name = name;
            input.value = value;
            form.append(input);
        }
        document.body.append(form);
        form.submit();
        form.remove();
    } catch (err) {
        showToast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = label;
    }
}

async function showPaymentResult(id) {
    if (id === 'unknown') {
        paymentNote = 'We could not read the result of your payment. If you paid, Pro normally starts within about 20 minutes.';
    } else {
        try {
            const res = await authFetch(`/api/payments/${encodeURIComponent(id)}`);
            if (!res || !res.ok) return;
            const { status, message } = await res.json();
            awaitedPayment = status === 'pending' ? id : null;
            if (status === 'paid') paymentNote = 'Payment received. Thank you!';
            else if (status === 'failed') paymentNote = `The payment did not go through.${message ? ` JazzCash said: ${message}` : ''}`;
            else paymentNote = 'JazzCash has not confirmed your payment yet. Pro starts as soon as it does.';
        } catch {
            return;
        }
    }
    await loadPro();
}

document.addEventListener('DOMContentLoaded', () => {
    // Coming back from the payment page
    const params = new URLSearchParams(location.search);
    const paymentId = params.get('payment');
    if (paymentId) {
        history.replaceState(null, '', location.pathname);
        if (auth.token) {
            switchView('pro');
            showPaymentResult(paymentId);
        }
    }

    // On a phone the payment page can open on top of the app, which then never
    // sees the result itself.
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && awaitedPayment && auth.token) showPaymentResult(awaitedPayment);
    });
    // The browser's Back button can bring the page back as it was left
    window.addEventListener('pageshow', (e) => {
        if (e.persisted && proPlan) renderPro();
    });
});
