// Public booking form ("Book a test drive") opened from a vehicle post. French first, English on request.
const box = document.getElementById('booking');
const token = location.pathname.split('/').filter(Boolean)[1] || '';
const params = new URLSearchParams(location.search);
const source = params.get('src') || '';
let lang = params.get('lang') === 'en' ? 'en' : 'fr';
let info = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const T = {
  fr: {
    switch: 'English',
    title: 'Prendre rendez-vous',
    intro: 'Choisissez le moment qui vous convient. Notre équipe vous appellera pour confirmer.',
    stock: 'Stock',
    demo: 'Démonstrateur',
    name: 'Nom complet',
    phone: 'Téléphone',
    email: 'Courriel',
    when: 'Date et heure souhaitées',
    whenHint: 'Heure de {city}. Le rendez-vous est confirmé par téléphone.',
    send: 'Envoyer ma demande',
    sending: 'Envoi…',
    privacy: 'Vos renseignements servent seulement à traiter cette demande. Politique de confidentialité',
    thanks: 'Merci !',
    thanksText: 'Votre demande est envoyée. Notre équipe vous contactera bientôt pour confirmer votre rendez-vous.',
    callUs: 'Pour nous joindre :',
    gone: 'Ce véhicule n’est plus disponible.',
    goneText: 'Il a peut-être été vendu. Appelez-nous, nous avons sûrement un véhicule semblable pour vous.',
    invalid: 'Ce lien de rendez-vous n’est pas valide.',
    offline: 'Impossible d’envoyer la demande. Vérifiez votre connexion et réessayez.',
    errors: {
      'Enter your name': 'Entrez votre nom.',
      'Enter a phone number with the area code': 'Entrez un numéro de téléphone avec l’indicatif régional.',
      'Enter a valid email address': 'Entrez une adresse courriel valide.',
      'Choose a date and time': 'Choisissez une date et une heure.',
      'Choose a time in the future': 'Choisissez un moment dans le futur.',
      'Choose a date within the next 60 days': 'Choisissez une date dans les 60 prochains jours.',
      'Please agree to be contacted about this request': 'Cochez la case pour accepter d’être contacté au sujet de cette demande.',
      'Too many attempts. Try again in 15 minutes.': 'Trop de demandes. Réessayez dans 15 minutes.',
      'This vehicle is no longer available': 'Ce véhicule n’est plus disponible.',
    },
  },
  en: {
    switch: 'Français',
    title: 'Book an appointment',
    intro: 'Choose a time that suits you. Our team will call you to confirm.',
    stock: 'Stock',
    demo: 'Demo',
    name: 'Full name',
    phone: 'Phone',
    email: 'Email',
    when: 'Preferred date and time',
    whenHint: '{city} time. The appointment is confirmed by phone.',
    send: 'Send my request',
    sending: 'Sending…',
    privacy: 'Your information is used only to handle this request. Privacy policy',
    thanks: 'Thank you!',
    thanksText: 'Your request has been sent. Our team will contact you soon to confirm your appointment.',
    callUs: 'To reach us:',
    gone: 'This vehicle is no longer available.',
    goneText: 'It may have been sold. Give us a call: we likely have a similar vehicle for you.',
    invalid: 'This booking link is not valid.',
    offline: 'The request could not be sent. Check your connection and try again.',
    errors: {},
  },
};
const t = (k) => T[lang][k];
const money = (n) => (n == null ? '' : new Intl.NumberFormat(lang === 'en' ? 'en-CA' : 'fr-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 }).format(n));
const km = (n) => (n == null ? '' : `${new Intl.NumberFormat(lang === 'en' ? 'en-CA' : 'fr-CA').format(n)} ${info.dealership.distance_unit || 'km'}`);
const pad = (n) => String(n).padStart(2, '0');
const localInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const city = () => (info.dealership.timezone || '').split('/').pop().replace(/_/g, ' ') || 'local';

function header() {
  const d = info.dealership;
  if (d.brand_color && /^#[0-9a-f]{6}$/i.test(d.brand_color)) document.documentElement.style.setProperty('--accent', d.brand_color);
  return `<div class="row booking-top">
      <span class="l-brand">${d.logo_url ? `<img class="booking-logo" src="${esc(d.logo_url)}" alt="">` : ''}${esc(d.name)}</span>
      <span class="spacer"></span>
      <button type="button" class="small" id="lang">${t('switch')}</button>
    </div>`;
}

function vehicleBlock() {
  const v = info.vehicle;
  return `<div class="booking-vehicle">
      ${v.photo ? `<img src="${esc(v.photo)}" alt="">` : ''}
      <div><strong>${esc(v.title)}</strong>
        <div class="small muted">${[v.stock_number && `${t('stock')} #${esc(v.stock_number)}`, v.condition === 'demo' && t('demo'), v.mileage != null && km(v.mileage)].filter(Boolean).join(' · ')}</div>
        ${v.price != null ? `<div class="booking-price">${money(v.price)}</div>` : ''}
      </div>
    </div>`;
}

const contact = () => (info.dealership.phone ? `<p>${t('callUs')} <a href="tel:${esc(info.dealership.phone.replace(/[^\d+]/g, ''))}"><strong>${esc(info.dealership.phone)}</strong></a></p>` : '');

function render() {
  document.documentElement.lang = lang;
  document.title = `${t('title')} · ${info.dealership.name}`;
  if (!info.vehicle.available) {
    box.innerHTML = `${header()}${vehicleBlock()}<h1>${t('gone')}</h1><p class="muted">${t('goneText')}</p>${contact()}`;
    return bindLang();
  }
  const now = new Date();
  const min = new Date(now.getTime() + 60 * 60_000);
  const max = new Date(now.getTime() + info.max_days_ahead * 86_400_000);
  const consent = info.consent[lang];
  box.innerHTML = `${header()}
    <h1>${t('title')}</h1>
    ${vehicleBlock()}
    <p class="muted" style="margin:0">${t('intro')}</p>
    <form id="form" class="stack" novalidate>
      <label class="field"><span>${t('name')}</span><input name="name" required autocomplete="name" maxlength="100"></label>
      <label class="field"><span>${t('phone')}</span><input name="phone" type="tel" required autocomplete="tel" inputmode="tel" maxlength="30"></label>
      <label class="field"><span>${t('email')}</span><input name="email" type="email" required autocomplete="email" maxlength="200"></label>
      <label class="field"><span>${t('when')}</span><input name="preferred_at" type="datetime-local" required min="${localInput(min)}" max="${localInput(max)}" step="900">
        <small class="muted">${t('whenHint').replace('{city}', esc(city()))}</small></label>
      <label class="booking-consent"><input type="checkbox" name="consent_contact" required> <span>${esc(consent.contact)}</span></label>
      <label class="booking-consent"><input type="checkbox" name="consent_marketing"> <span>${esc(consent.marketing)}</span></label>
      <input class="booking-hp" name="company" tabindex="-1" autocomplete="off" aria-hidden="true">
      <div id="error" class="banner bad" hidden></div>
      <button class="primary big" id="send">${t('send')}</button>
      <p class="small muted" style="margin:0"><a href="/privacy" target="_blank" rel="noopener">${t('privacy')}</a></p>
    </form>`;
  bindLang();
  const form = document.getElementById('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const body = {
      name: f.get('name'),
      phone: f.get('phone'),
      email: f.get('email'),
      preferred_at: f.get('preferred_at'),
      consent_contact: f.get('consent_contact') === 'on',
      consent_marketing: f.get('consent_marketing') === 'on',
      company: f.get('company'),
      language: lang,
      source,
    };
    const err = document.getElementById('error');
    err.hidden = true;
    if (!body.consent_contact) return showError('Please agree to be contacted about this request');
    const btn = document.getElementById('send');
    btn.disabled = true;
    btn.textContent = t('sending');
    try {
      const res = await fetch(`/api/public/booking/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '');
      box.innerHTML = `${header()}<h1>${t('thanks')}</h1>${vehicleBlock()}<p>${t('thanksText')}</p>${contact()}`;
      bindLang(true);
    } catch (error) {
      showError(error.message);
      btn.disabled = false;
      btn.textContent = t('send');
    }
  };
}

function showError(message) {
  const err = document.getElementById('error');
  err.textContent = (lang === 'fr' && T.fr.errors[message]) || message || t('offline');
  err.hidden = false;
  err.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function bindLang(done = false) {
  document.getElementById('lang').onclick = () => {
    lang = lang === 'fr' ? 'en' : 'fr';
    if (done) {
      box.querySelector('h1').textContent = t('thanks');
      box.querySelector('p').textContent = t('thanksText');
      document.getElementById('lang').textContent = t('switch');
      return;
    }
    render();
  };
}

async function load() {
  try {
    const res = await fetch(`/api/public/booking/${encodeURIComponent(token)}`);
    if (!res.ok) throw new Error(String(res.status));
    info = await res.json();
    render();
  } catch {
    box.innerHTML = `<h1>${T.fr.invalid}</h1><p class="muted">${T.en.invalid}</p>`;
  }
}
load();
