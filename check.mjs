// Surveillance de la disponibilité des VPS OVH (datacenters Europe) pour la Tunisie.
// Vérifie VPS-2 2027 et VPS-3 2027 dans le configurateur OVH et envoie un email
// (SMTP OVH) quand un datacenter européen repasse "Disponible".
//
// Détection : on ouvre le configurateur, on clique l'onglet "Europe", puis on lit
// le texte rendu :
//   - "Aucune localisation disponible" -> indisponible
//   - "Disponible maintenant"          -> disponible
//   - sinon                            -> inconnu (on n'alerte PAS, screenshot de debug)
//
// Anti-spam : on ne notifie qu'au PASSAGE vers "disponible" (state.json mémorise
// le dernier état connu ; il est committé par le workflow).

import { chromium } from 'playwright';
import nodemailer from 'nodemailer';
import { readFileSync, writeFileSync } from 'node:fs';

const PLANS = [
  { code: 'vps-2027-model2', name: 'VPS-2 2027' },
  { code: 'vps-2027-model3', name: 'VPS-3 2027' },
];
const BASE = 'https://www.ovhcloud.com/fr-tn/vps/configurator/?planCode=';
const STATE_FILE = 'state.json';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveState(s) {
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + '\n');
}

async function dismissCookies(page) {
  // Bannière de consentement OVH (CMP Commanders Act). Son overlay (.cmp-overlay)
  // intercepte TOUS les clics tant qu'il est présent -> il faut le fermer avant de
  // cliquer l'onglet région. On choisit l'option la plus respectueuse de la vie
  // privée : "Poursuivre sans accepter". Le choix est mémorisé dans le contexte,
  // donc la bannière ne réapparaît pas pour le 2e plan (le waitFor retombe alors
  // dans le catch sans incidence).
  const btn = page
    .locator('#header_tc_privacy_button, button:has-text("Poursuivre sans accepter")')
    .first();
  try {
    await btn.waitFor({ state: 'visible', timeout: 8000 });
    await btn.click({ timeout: 5000 });
    await page.locator('.cmp-overlay').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {});
  } catch {
    /* pas de bannière (consentement déjà donné dans ce contexte) */
  }
}

async function dismissGeoModal(page) {
  // OVH affiche une modale de redirection géographique selon l'IP visiteuse
  // ("Vous semblez être localisé en ..."). Depuis un runner GitHub (IP US) elle
  // apparaît et recouvre le configurateur -> bloque le clic sur l'onglet région.
  // On la ferme en restant sur le site actuel (fallback : "Fermer").
  for (const label of ['Rester sur le site actuel', 'Fermer']) {
    const b = page.locator('button, a').filter({ hasText: label }).first();
    try {
      await b.waitFor({ state: 'visible', timeout: label === 'Rester sur le site actuel' ? 6000 : 1500 });
      await b.click({ timeout: 5000 });
      await page.waitForTimeout(800);
      return;
    } catch {
      /* ce bouton n'est pas là -> on essaie le suivant */
    }
  }
}

// Région surveillée : le texte EXACT de l'onglet (role="tab") du configurateur.
const REGION_TAB = 'Europe';

async function checkPlan(page, plan) {
  await page.goto(BASE + plan.code, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await dismissGeoModal(page);
  await dismissCookies(page);
  await dismissGeoModal(page); // au cas où la modale géo s'affiche après la bannière cookies

  // Attendre que la tablist des régions soit HYDRATÉE et STABLE avant d'agir.
  // Sinon, React remonte le composant (l'id du panneau change, l'onglet actif
  // bascule de "Europe" par défaut vers "Asie") et un clic pendant le remount
  // atterrit sur un nœud détaché -> l'onglet ne bascule jamais. On attend donc :
  // un onglet "Europe" présent ET un onglet région déjà sélectionné avec son
  // panneau câblé (aria-controls ...content-...).
  try {
    await page.waitForFunction(
      (name) => {
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        const hasEurope = tabs.some((e) => e.textContent.trim() === name);
        const selectedWired = tabs.some(
          (e) =>
            e.getAttribute('aria-selected') === 'true' &&
            (e.getAttribute('aria-controls') || '').includes('content-'),
        );
        return hasEurope && selectedWired;
      },
      REGION_TAB,
      { timeout: 45000 },
    );
  } catch {
    return 'unknown'; // page non rendue (challenge bot, redesign, timeout)
  }
  await page.waitForTimeout(800); // petit répit post-hydratation

  // Clic sur l'onglet région via Playwright (vrais événements souris ; un
  // element.click() dans evaluate n'est PAS pris en compte par React en headless).
  // On confirme la bascule et on relance le clic si elle n'a pas pris (remount).
  const isSelected = (name) => {
    const t = [...document.querySelectorAll('[role="tab"]')].find((e) => e.textContent.trim() === name);
    return !!(t && t.getAttribute('aria-selected') === 'true' && t.getAttribute('aria-controls'));
  };
  let selected = false;
  for (let attempt = 0; attempt < 3 && !selected; attempt++) {
    try {
      await page.getByRole('tab', { name: REGION_TAB, exact: true }).first().click({ timeout: 8000 });
    } catch {
      /* nœud détaché pendant le remount -> on relance */
    }
    selected = await page
      .waitForFunction(isSelected, REGION_TAB, { timeout: 6000 })
      .then(() => true)
      .catch(() => false);
  }
  if (!selected) return 'unknown'; // bascule non confirmée

  // On lit UNIQUEMENT le panneau de la région (via aria-controls), en attendant que
  // son contenu de disponibilité soit chargé (jusqu'à 15 s). Pas de repli sur un
  // autre panneau -> pas de fuite du "Disponible maintenant" transitoire de l'Asie.
  return await page.evaluate(async (name) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const t = [...document.querySelectorAll('[role="tab"]')].find((e) => e.textContent.trim() === name);
      if (t && t.getAttribute('aria-selected') === 'true') {
        const pid = t.getAttribute('aria-controls');
        const panel = pid ? document.getElementById(pid) : null;
        const text = panel ? panel.innerText.trim() : '';
        // Dispo = une localisation commandable ("Disponible maintenant"). On teste
        // ça EN PREMIER (prioritaire sur tout message d'indispo).
        if (/Disponible maintenant/i.test(text)) return 'available';
        // Indispo = aucun datacenter Europe commandable. OVH a DEUX formulations
        // selon l'état (image sélectionnée ou non) :
        //  - "Aucune localisation disponible pour le moment"
        //  - "Plus de choix de localisation / D'autres localisations sont
        //     disponibles avec une autre image" (vu depuis les runners GitHub)
        if (/Aucune localisation disponible|Plus de choix de localisation|D'autres localisations sont disponibles/i.test(text)) {
          return 'unavailable';
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    return 'unknown'; // pas de signal fiable dans le délai
  }, REGION_TAB);
}

async function sendMail(available) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_TO, MAIL_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !MAIL_TO) {
    console.log('\u26a0\ufe0f  SMTP non configure (secrets manquants) -> email NON envoye.');
    return;
  }
  const port = Number(SMTP_PORT || 465);
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port,
    secure: port === 465, // 465 = SSL, 587 = STARTTLS
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  const lines = available.map((p) => `\u2022 ${p.name} : DISPONIBLE en Europe\n  ${BASE}${p.code}`);
  const body =
    'Bonne nouvelle \u2014 un VPS OVH que tu surveilles est de nouveau disponible en Europe :\n\n' +
    lines.join('\n') +
    '\n\nLe stock part vite, commande rapidement :\n' +
    'https://www.ovhcloud.com/fr-tn/vps/\n\n' +
    '\u2014 Bot de surveillance (GitHub Actions)';
  await transporter.sendMail({
    from: MAIL_FROM || SMTP_USER,
    to: MAIL_TO,
    subject: `\ud83d\udfe2 OVH VPS dispo en Europe : ${available.map((p) => p.name).join(', ')}`,
    text: body,
  });
  console.log('\ud83d\udce7 Email envoye a', MAIL_TO);
}

(async () => {
  const state = loadState();
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'] });
  const context = await browser.newContext({ userAgent: UA, locale: 'fr-FR', viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();

  const nowAvailable = [];
  for (const plan of PLANS) {
    let status = 'unknown';
    // Jusqu'à 2 tentatives : le 1er plan sur une page "froide" renvoie parfois
    // "unknown" (modale géo / hydratation lente). Une relance suffit en général.
    for (let attempt = 0; attempt < 2; attempt++) {
      try { status = await checkPlan(page, plan); }
      catch (e) { console.log(`Erreur ${plan.name}:`, e.message); status = 'unknown'; }
      if (status !== 'unknown') break;
    }
    console.log(`${plan.name} (${plan.code}) -> ${status}`);

    if (status === 'unknown') {
      try { await page.screenshot({ path: `debug-${plan.code}.png` }); } catch { /* ignore */ }
    }
    const prev = state[plan.code] || 'unavailable';
    if (status === 'available' && prev !== 'available') nowAvailable.push(plan);
    if (status !== 'unknown') state[plan.code] = status; // on ne mémorise jamais "unknown"
  }

  await browser.close();

  if (nowAvailable.length) {
    try { await sendMail(nowAvailable); }
    catch (e) { console.log('Echec envoi email:', e.message); }
  } else {
    console.log('Rien de nouveau (aucun passage vers "disponible").');
  }

  saveState(state);
  console.log('Etat memorise:', JSON.stringify(state));
})();
