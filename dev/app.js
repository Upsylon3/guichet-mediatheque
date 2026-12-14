'use strict';
// Parcours du guichet et services communs aux activités.
const $ = (id) => document.getElementById(id),
  api = globalThis.guichetDirectory;
// Échapper les valeurs avant leur insertion dans les fragments HTML.
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );
const opts = (items, selected) =>
  items
    .map(
      (x) =>
        `<option ${x === selected ? 'selected' : ''} value="${esc(x)}">${esc(x)}</option>`,
    )
    .join('');
const field = (label, name, value = '', type = 'text', extra = '') =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const select = (label, name, items, value) => {
  const labels =
    name === 'scope'
      ? {
          one: 'Cette séance',
          following: 'Celle-ci et les suivantes',
          all: 'Toute la série',
        }
      : name === 'mode'
        ? { inscription: 'Sur inscription', libre: 'Entrée libre' }
        : name === 'frequency'
          ? { week: 'Semaine(s)', month: 'Mois' }
          : {};
  return `<label>${label}<select name="${name}">${items.map((x) => `<option value="${esc(x)}" ${x === value ? 'selected' : ''}>${esc(labels[x] || x)}</option>`).join('')}</select></label>`;
};
// Ces contrôles adaptent l’interface ; le serveur reste responsable des habilitations.
const admin = () => api.profile === 'administrateur';
// État partagé confirmé et caches locaux de la session courante.
let state = {
    boards: [],
    videos: [],
    events: [],
    trash: [],
    totals: [],
    settings: { stations: {} },
  },
  people = {},
  poll,
  refreshPromise,
  completedCardAt = -Infinity,
  personRequest = 0,
  initialized = false;
let month = new Date(),
  selectedDate = '',
  lastVideo = {},
  lastUndo,
  tableFilters = {},
  selectedEvent = null;
const selectedRows = {};
// Conserver les identités incomplètes et les brouillons jusqu’à leur enregistrement.
const drafts = new Map(),
  pending = new Set();
const day = () =>
  state.day ||
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(
    new Date(),
  );
const iso = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const labelDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR');
const nameOf = (card) =>
  [people[card]?.prenom, people[card]?.nom].filter(Boolean).join(' ');
const cardLabel = (card) => [card, nameOf(card)].filter(Boolean).join(' · ');
const searchKey = (value) =>
  value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('fr').trim();
const matchesPerson = (person, query) => {
  const key = searchKey(cardLabel(person.carte));
  return searchKey(query).split(/\s+/).every((part) => key.includes(part));
};
const may = (right) =>
  admin() ||
  (!['bulk', 'export', 'stats'].includes(right) &&
    (right === 'events'
      ? state.settings.manageEvents
      : (state.settings.permissions?.[right] ??
        ['edit', 'cancel'].includes(right))));
const record = (id) =>
  [
    ...state.boards,
    ...state.videos,
    ...state.events,
    ...state.events.flatMap((e) => [...e.guests, ...e.counts]),
    ...state.trash,
  ].find((x) => x.id === id);
const rows = (items) => items.map((x) => ({ id: x.id, revision: x.revision }));
const notice = (text) => ($('notice').textContent = text);
const cardPattern = api.demo
  ? 'required pattern="ESSAI-[0-9]{1,4}" title="Utiliser une carte ESSAI" placeholder="ESSAI-01"'
  : 'required data-card maxlength="7" inputmode="numeric" pattern="[0-9]{7}" title="Saisir les 7 chiffres imprimés sous le code-barres" placeholder="0000001"';
// Adapter la structure commune au mode autonome ou au guichet connecté.
document.querySelector('header .muted').textContent = api.demo
  ? 'Démonstration autonome · données fictives'
  : 'Guichet médiathèque';
if (api.demo) $('role').closest('label').hidden = false;
for (const input of document.querySelectorAll('input[name=card]')) {
  if (!api.demo) {
    input.maxLength = 7;
    input.inputMode = 'numeric';
  }
  input.pattern = api.demo ? 'ESSAI-[0-9]{1,4}' : '[0-9]{7}';
  input.placeholder = api.demo ? 'ESSAI-01' : '0000001';
  input.title = api.demo
    ? 'Carte fictive de la forme ESSAI-01'
    : 'Saisir les 7 chiffres imprimés sous le code-barres';
}
for (const label of document.querySelectorAll('label'))
  if (
    label.firstChild?.nodeType === Node.TEXT_NODE &&
    label.firstChild.textContent === 'Carte (7 chiffres)'
  )
    label.firstChild.textContent = api.demo
      ? 'Carte fictive'
      : 'Carte (7 chiffres)';
$('lookup').placeholder = api.demo ? 'ESSAI-01 ou nom' : '0000001 ou nom';
$('board')
  .querySelector('.fields')
  .insertAdjacentHTML(
    'beforeend',
    field('Date', 'date', day(), 'date', 'required') +
      '<output name="boxTitle"></output>',
  );
$('board').insertAdjacentHTML(
  'afterend',
  '<div class="actions"><button type="button" id="boardDay" aria-pressed="true">Jour sélectionné</button><button type="button" id="boardAll" aria-pressed="false">Toutes les consultations</button><label>Filtrer les consultations<input id="filter-soc"></label><button id="bulkBoard">Corriger la sélection</button></div>',
);
$('videos').insertAdjacentHTML(
  'beforebegin',
  '<div class="actions" id="videoListTools"><label>Filtrer les inscriptions<input id="filter-vid"></label><button id="bulkVideo" disabled>Déplacer la sélection</button></div>',
);
$('ani')
  .querySelector('.bar')
  .insertAdjacentHTML(
    'afterend',
    '<div class="bar"><h2>Séances d’animation</h2><button id="quickRegister" class="primary">Inscrire</button></div>',
  );
$('quickRegister').onclick = quickRegistration;
$('calendar').insertAdjacentHTML(
  'afterend',
  '<h3>Tableau des séances</h3><label>Filtrer les séances<input id="filter-ani"></label><div id="eventsTable"></div>',
);
$('openAdmin').insertAdjacentHTML(
  'afterend',
  '<button id="openTrash">Corbeille</button><button id="undo" disabled>Annuler la dernière opération</button>',
);
$('deleteUser').insertAdjacentHTML(
  'beforebegin',
  '<button type="button" id="replaceCard" hidden>Changer le numéro de carte</button>',
);
$('deleteUser').insertAdjacentHTML(
  'afterend',
  '<button type="button" id="mergeUser" hidden>Remplacer / fusionner la carte</button><button type="button" id="undoMerge" hidden>Annuler la fusion du jour</button>',
);
$('pending').insertAdjacentHTML(
  'afterend',
  '<section id="trash" hidden><h2>Corbeille des 30 derniers jours et des réservations futures</h2><p>Les administrateurs peuvent supprimer définitivement le contenu de la corbeille.</p><button id="emptyTrash" type="button" hidden>Vider la corbeille</button><div id="trashList"></div></section>',
);
$('config').insertAdjacentHTML(
  'beforeend',
  `<h3>Disponibilité du poste</h3><label><span><input name="enabled" type="checkbox" checked> Poste ouvert</span></label>${field('Usage ou nom secondaire', 'postAlias', '', 'text', 'maxlength="50"')}${field('Consigne affichée', 'instruction')}
<h3>Exception pour une date</h3><div class="fields">${field('Date de l’exception', 'exceptionDate', '', 'date')}<label><span><input type="checkbox" name="exceptionClosed"> Fermer le poste ce jour</span></label></div>
<label>Créneaux exceptionnels (un par ligne)<textarea name="exceptionSlots" rows="3"></textarea></label><label>Jeux exceptionnels (un par ligne)<textarea name="exceptionGames" rows="3"></textarea></label><p>Une date et des horaires vides conservent la grille habituelle. Les réservations incompatibles bloquent l’enregistrement.</p>
<h3>Journées fermées</h3><label>Dates AAAA-MM-JJ (une par ligne)<textarea name="closedDates" rows="3"></textarea></label>
<h3>Actions déléguées aux agents</h3>${['edit', 'cancel', 'templates'].map((k, i) => `<label><span><input type="checkbox" name="permission-${k}"> ${['Modifier les consultations et déplacer les inscriptions', 'Retirer les consultations et les inscriptions', 'Créer, modifier ou supprimer les modèles d’animation'][i]}</span></label>`).join('')}
<h3>Boîtes de jeux de société</h3><div class="fields">${field('Numéro de boîte', 'boxCode')}${field('Titre', 'boxTitle')}${select('Secteur de la boîte', 'boxSector', ['Jeunesse', 'Pop Zone'], 'Jeunesse')}</div><p>Pour ajouter ou corriger une boîte, renseigner ces champs puis enregistrer les réglages.</p>`,
);
$('config')
  .elements.games.closest('label')
  .insertAdjacentHTML(
    'beforebegin',
    `<label>Grille concernée<select name="weekday"><option value="default">Grille habituelle</option>${['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'].map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></label>`,
  );
$('config').insertAdjacentHTML(
  'beforeend',
  '<h3>Types d’animation</h3><label>Types proposés (un par ligne)<textarea name="eventTypes" rows="3"></textarea></label>',
);
$('config').append($('config').querySelector('.actions'), $('configMsg'));

// Mutualiser les lectures en cours pour éviter des rafraîchissements concurrents.
async function refresh(force = false) {
  if (refreshPromise) {
    await refreshPromise;
    if (!force) return;
  }
  refreshPromise = (async () => {
    try {
      const [next, list, profile] = await Promise.all([
        api.state(),
        api.list(),
        api.currentProfile(),
      ]);
      const changed =
        api.profile !== profile ||
        JSON.stringify(state) !== JSON.stringify(next) ||
        JSON.stringify(Object.values(people)) !== JSON.stringify(list);
      api.profile = profile;
      state = next;
      people = Object.fromEntries(list.map((p) => [p.carte, p]));
      if (changed) render();
      for (const input of document.querySelectorAll('input[name=card]'))
        updateKnown(input);
      if ($('syncStatus'))
        $('syncStatus').textContent =
          'Données partagées synchronisées · ' +
          new Date().toLocaleTimeString('fr-FR');
    } catch (error) {
      if ($('syncStatus'))
        $('syncStatus').textContent = 'Non synchronisé : ' + error.message;
      throw error;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}
api.onReady = async () => {
  clearInterval(poll);
  await refresh(true);
  if (!initialized) {
    month = new Date(day().slice(0, 7) + '-01T12:00:00');
    $('board').elements.date.value = day();
      selectedDate = day();
    initialized = true;
  }
  $('board').elements.date.min = day();
  render();
  poll = setInterval(() => {
    if (api.profile) refresh().catch(() => {});
  }, 2000);
};
function updateKnown(input) {
  const output =
    input.closest('.player')?.querySelector('output') ||
    input.form?.querySelector('[name=known]');
  if (output) output.value = nameOf(input.value.trim());
}
document.addEventListener('input', (e) => {
  const input = e.target;
  if (input.name === 'card' || input.hasAttribute('data-card')) {
    const before = input.value;
    input.value = api.demo ? before.trim() : before.replace(/[^0-9]/g, '').slice(0, 7);
    input.setCustomValidity('');
    if (input.name === 'card') updateKnown(input);
    if (!api.demo && input.value.length === 7 && document.activeElement === input) {
      const controls = [...input.form.elements];
      const next = controls.slice(controls.indexOf(input) + 1).find((control) =>
        control.matches('input:not([readonly]), select, button:not(.removePlayer)') &&
        !control.disabled && control.getClientRects().length,
      );
      if (next) {
        completedCardAt = performance.now();
        next.focus();
      }
    }
  }
}, true);
document.addEventListener('keydown', (event) => {
  // Certaines douchettes ajoutent immédiatement une touche Entrée ou Tab.
  if (['Enter', 'Tab'].includes(event.key) && performance.now() - completedCardAt < 90) {
    event.preventDefault();
    completedCardAt = -Infinity;
  }
}, true);
document.addEventListener(
  'invalid',
  (e) => {
    if (e.target.name === 'card')
      e.target.setCustomValidity(
        api.demo
          ? 'Carte fictive de la forme ESSAI-01'
          : 'Saisir les 7 chiffres imprimés sous le code-barres',
      );
  },
  true,
);
function modal(title, html) {
  $('heading').textContent = title;
  $('body').innerHTML = html;
  if (!$('modal').open) $('modal').showModal();
}
$('close').onclick = () => $('modal').close();
// Signaler les conflits de révision sans effacer la saisie de l’agent.
function conflict(error, form) {
  if (!['40001', 'PT409'].includes(error.code) || !error.details) return;
  let current;
  try {
    current = JSON.parse(error.details);
  } catch {
    return;
  }
  const existing = form.querySelector('.conflict');
  existing?.remove();
  const section = document.createElement('details');
  section.className = 'conflict';
  section.open = true;
  const summary = document.createElement('summary');
  summary.textContent = 'Comparer avec la version du serveur';
  const text = document.createElement('p');
  const labels = {
    date: 'Date',
    card: 'Carte',
    kids: 'Enfants',
    adults: 'Adultes',
    box: 'Boîte',
    sector: 'Secteur',
    slot: 'Début',
    end: 'Fin',
    post: 'Poste',
    game: 'Jeu',
    title: 'Titre',
    time: 'Heure',
    cap: 'Plafond',
    prenom: 'Prénom',
    nom: 'Nom',
    date_naissance: 'Naissance',
    note_interne: 'Note',
  };
  text.textContent = current.stations
    ? Object.entries(current.stations)
        .map(
          ([name, p]) =>
            `${name} : ${p.capacity} place(s), ${p.games.join(', ')}, ${p.slots.join(', ')}`,
        )
        .join(' | ')
    : Object.entries(labels)
        .filter(([k]) => current[k] !== undefined)
        .map(([k, label]) => label + ' : ' + (current[k] ?? ''))
        .join(' · ');
  const p = document.createElement('p');
  p.textContent =
    'Votre brouillon reste dans le formulaire. Fermer puis rouvrir la fiche charge la version du serveur.';
  section.append(summary, p, text);
  form.append(section);
}
// Centraliser la soumission, la reprise après erreur et l’annulation éventuelle.
async function submit(form, msg, action, data, onSuccess, undo) {
  if (form.dataset.saving) return;
  const controls = [
    ...form.querySelectorAll('input,select,textarea,button'),
  ].filter((x) => !x.disabled);
  form.dataset.saving = '1';
  controls.forEach((x) => (x.disabled = true));
  const operation = form.dataset.operation || crypto.randomUUID();
  form.dataset.operation = operation;
  let focus;
  try {
    const result =
      typeof action === 'function'
        ? await action()
        : await api.command(action, data, operation);
    await refresh(true);
    if (undo) {
      lastUndo = undo(result);
      $('undo').disabled = false;
    } else if (typeof action === 'string') {
      lastUndo = null;
      $('undo').disabled = true;
    }
    focus = await onSuccess?.(result);
    delete form.dataset.operation;
    return true;
  } catch (error) {
    $(msg).textContent =
      'Écriture non confirmée. Saisie conservée. ' + error.message;
    conflict(error, form);
  } finally {
    delete form.dataset.saving;
    controls.forEach((x) => (x.disabled = false));
    focus?.focus();
  }
}
async function command(
  action,
  data,
  message = 'Modification enregistrée.',
  undo,
) {
  return submit(
    document.createElement('form'),
    'notice',
    action,
    data,
    () => {
      notice(message);
    },
    undo,
  );
}
const inverseAdd = (kind, result) => ({
  action: kind + '.remove',
  data: { rows: rows(result.ids.map(record).filter(Boolean)) },
});
async function remove(kind, items) {
  if (
    !confirm(
      `Retirer ${items.length} saisie(s) ? Elles resteront dans la corbeille jusqu’à l’expiration des 30 jours suivant leur date d’activité.`,
    )
  )
    return;
  await command(
    kind + '.remove',
    { rows: rows(items) },
    'Saisie retirée.',
    (result) => ({
      action: kind + '.restore',
      data: { rows: rows(result.ids.map(record).filter(Boolean)) },
    }),
  );
}
$('undo').onclick = async () => {
  if (!lastUndo) return;
  const undo = lastUndo;
  if (await command(undo.action, undo.data, 'Dernière opération annulée.')) {
    lastUndo = null;
    $('undo').disabled = true;
  }
};
$('openTrash').onclick = () => {
  $('trash').hidden = !$('trash').hidden;
  renderTrash();
};
// Confirmer un instantané : le serveur refuse de supprimer une corbeille modifiée depuis.
$('emptyTrash').onclick = async () => {
  if (!admin() || !state.trash.length) return;
  const selected = rows(state.trash);
  if (
    !confirm(
      `Vider définitivement la corbeille (${selected.length} élément(s)) ? Les participants et comptages rattachés aux animations supprimées seront également effacés. Cette action est irréversible.`,
    )
  )
    return;
  await submit($('trash'), 'notice', 'trash.empty', { rows: selected }, () => {
    notice('Corbeille vidée définitivement.');
  });
  renderTrash();
};
// Présenter les éléments supprimés dont la restauration reste contrôlée par le service.
function renderTrash() {
  $('emptyTrash').hidden = !admin();
  $('emptyTrash').disabled = !state.trash.length || !!$('trash').dataset.saving;
  $('trashList').replaceChildren();
  for (const item of state.trash) {
    const row = document.createElement('div');
    row.className = 'row';
    const text = document.createElement('span');
    text.textContent = [
      labelDate(item.date),
      {
        soc: 'Consultation',
        vid: 'Jeux vidéo',
        ani: 'Animation',
        guest: 'Participant',
        count: 'Comptage',
      }[item.kind],
      item.title || cardLabel(item.card),
    ].join(' · ');
    const b = document.createElement('button');
    b.textContent = 'Restaurer';
    b.onclick = () => {
      if (['guest', 'count'].includes(item.kind) && !confirmHorizon(item.date))
        return;
      return command(
        {
          soc: 'board',
          vid: 'video',
          ani: 'event',
          guest: 'guest',
          count: 'count',
        }[item.kind] + '.restore',
        { rows: rows([item]), confirmEarly: beyondHorizon(item.date) },
        'Saisie restaurée.',
      );
    };
    row.append(text, b);
    $('trashList').append(row);
  }
  if (!state.trash.length) $('trashList').textContent = 'Corbeille vide.';
}

// Annuaire et compléments : aucun rafraîchissement ne remplace un brouillon.
let userPage = 0;
const pageSize = 25;
function userList() {
  const query = $('filterUsers').value;
  const users = Object.values(people)
    .filter((person) => matchesPerson(person, query))
    .sort((a, b) => (a.nom || '').localeCompare(b.nom || '', 'fr') ||
      (a.prenom || '').localeCompare(b.prenom || '', 'fr') ||
      a.carte.localeCompare(b.carte));
  userPage = Math.min(userPage, Math.max(0, Math.ceil(users.length / pageSize) - 1));
  const from = userPage * pageSize;
  const pageUsers = users.slice(from, from + pageSize);
  $('userList').innerHTML = users.length
    ? '<table><thead><tr><th scope="col">Nom</th><th scope="col">Prénom</th><th scope="col">Carte</th><th scope="col">Fiche</th></tr></thead><tbody>' +
      pageUsers.map((person) => `<tr><td>${esc(person.nom || '—')}</td><td>${esc(person.prenom || '—')}</td><td>${esc(person.carte)}</td><td><button type="button" data-person="${esc(person.carte)}" aria-label="Ouvrir la fiche ${esc(cardLabel(person.carte))}">Ouvrir</button></td></tr>`).join('') +
      '</tbody></table>'
    : '<p>Aucun usager trouvé.</p>';
  $('userPagination').hidden = users.length <= pageSize;
  $('userPrev').disabled = userPage === 0;
  $('userNext').disabled = from + pageSize >= users.length;
  $('userRange').textContent = `${from + 1}–${from + pageUsers.length} sur ${users.length}`;
}
for (const [id, offset] of [['userPrev', -1], ['userNext', 1]]) {
  $(id).onclick = () => {
    userPage += offset;
    userList();
  };
}
$('userList').onclick = (event) => {
  const card = event.target.closest('button[data-person]')?.dataset.person;
  if (card) openPerson(card);
};
$('openUsers').onclick = () => {
  $('users').hidden = !$('users').hidden;
  $('settings').hidden = true;
  userList();
};
$('filterUsers').oninput = () => {
  userPage = 0;
  userList();
};
$('createUser').onclick = () => openPerson();
// Garder la fiche indépendante du dialogue des activités et des changements de carte.
$('closePerson').onclick = () => {
  if (!$('personForm').dataset.saving) $('personDialog').close();
};
$('personDialog').addEventListener('cancel', (event) => {
  if ($('personForm').dataset.saving) event.preventDefault();
});

// Charger la fiche détaillée à la demande, séparément du cache de recherche.
async function openPerson(card = '', completion = false) {
  if ($('personForm').dataset.saving) return;
  const request = ++personRequest;
  let p = {};
  const loadingForm = $('personForm');
  for (const input of loadingForm.elements) input.disabled = true;
  try {
    if (card) p = completion ? people[card] : await api.get(card);
  } catch (error) {
    notice(error.message);
    return;
  } finally {
    if (request === personRequest)
      for (const input of loadingForm.elements) input.disabled = false;
  }
  if (request !== personRequest || !p || (completion && hasIdentity(p))) return;
  const form = $('personForm'),
    f = form.elements,
    draft = completion ? drafts.get(card) : undefined;
  form.reset();
  form.hidden = false;
  delete form.dataset.operation;
  f.card.value = card;
  f.card.readOnly = !!card;
  f.first.value = draft?.first ?? p.prenom ?? '';
  f.last.value = draft?.last ?? p.nom ?? '';
  f.birth.value = draft?.birth ?? p.date_naissance ?? '';
  f.birth.max = day();
  f.note.value = p.note_interne || '';
  form.dataset.revision = draft?.revision ?? p.revision ?? '';
  form.dataset.completion = String(completion);
  $('personTitle').textContent = completion ? 'Compléter la fiche usager' : card ? 'Fiche usager' : 'Nouvel usager';
  $('closePerson').textContent = completion ? 'Plus tard' : 'Fermer';
  $('noteDetails').hidden = !card || completion;
  $('noteDetails').open = false;
  $('replaceCard').hidden = !card || completion;
  $('deleteUser').hidden = !card || !admin() || completion;
  $('personMsg').textContent = '';
  $('mergeUser').hidden = !card || !admin() || completion;
  if (!$('personDialog').open) $('personDialog').showModal();
  const next = completion && [f.last, f.first, f.birth].find((input) => !input.value);
  (next || (card ? f.last : f.card)).focus();
}
$('personForm').oninput = (e) => {
  const form = e.currentTarget;
  if (form.dataset.completion !== 'true') return;
  const f = form.elements;
  drafts.set(f.card.value, {
    first: f.first.value,
    last: f.last.value,
    birth: f.birth.value,
    revision: form.dataset.revision,
  });
};
$('personForm').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target.elements,
    card = f.card.value.trim();
  submit(
    e.target,
    'personMsg',
    () =>
      api.save(
        card,
        {
          prenom: f.first.value.trim(),
          nom: f.last.value.trim(),
          date_naissance: f.birth.value,
          ...(e.target.dataset.completion === 'true' ? {} : { note_interne: f.note.value.trim() || null }),
        },
        !f.card.readOnly,
        +e.target.dataset.revision || undefined,
      ),
    null,
    () => {
      e.target.dataset.revision = people[card]?.revision || '';
      f.card.readOnly = true;
      $('noteDetails').hidden = false;
      $('replaceCard').hidden = false;
      $('deleteUser').hidden = !admin();
      pending.delete(card);
      drafts.delete(card);
      renderPending();
      notice('Fiche enregistrée.');
      $('personDialog').close();
    },
  );
};
$('deleteUser').onclick = () => {
  if (
    !admin() ||
    !confirm(
      'Supprimer cette fiche usager ? Les activités encore liées bloqueront la suppression.',
    )
  )
    return;
  const card = $('personForm').elements.card.value;
  submit(
    $('personForm'),
    'personMsg',
    () => api.remove(card),
    null,
    () => {
      $('personForm').hidden = true;
      $('personDialog').close();
      pending.delete(card);
      drafts.delete(card);
      notice('Fiche supprimée.');
    },
  );
};
function hasIdentity(person) {
  return Boolean(person?.prenom?.trim() && person?.nom?.trim() && person?.date_naissance);
}
function offerIdentity(cards) {
  for (const card of cards)
    if (people[card] && !hasIdentity(people[card])) pending.add(card);
  renderPending();
  const card = cards.find((value) => pending.has(value));
  if (card && !$('personDialog').open) return openPerson(card, true);
}
function renderPending() {
  const f = $('identity').elements,
    selected = f.reader.value;
  for (const card of pending)
    if (!people[card] || hasIdentity(people[card])) {
      pending.delete(card);
      drafts.delete(card);
    }
  f.reader.replaceChildren(
    ...[...pending].map((card) => new Option(cardLabel(card), card)),
  );
  if (pending.has(selected)) f.reader.value = selected;
  $('pending').hidden =
    pending.size === 0 || !['soc', 'vid', 'ani', 'users'].includes(activeTab);
}
$('identity').onsubmit = (e) => {
  e.preventDefault();
  openPerson(e.target.elements.reader.value, true);
};

function search(selectedCard) {
  const query = $('lookup').value.trim(),
    list = $('results');
  list.replaceChildren();
  if (!query) return;
  const matches = Object.values(people).filter((person) => matchesPerson(person, query));
  const card = selectedCard || (people[query] ? query : matches.length === 1 ? matches[0].carte : '');
  if (!card) {
    for (const person of matches) {
      const button = document.createElement('button');
      button.textContent = cardLabel(person.carte);
      button.onclick = () => {
        $('lookup').value = person.carte;
        search(person.carte);
      };
      list.append(button);
    }
    if (!matches.length) list.textContent = 'Aucun usager trouvé.';
    return;
  }
  const lines = [
    cardLabel(card),
    ...state.boards
      .filter((x) => x.card === card)
      .map(
        (x) =>
          `${labelDate(x.date)} · ${x.sector} · boîte ${x.box} · ${x.kids + x.adults} personnes`,
      ),
    ...state.videos
      .filter((x) => x.card === card)
      .map(
        (x) =>
          `${labelDate(x.date)} · ${x.slot}–${x.end} · ${x.post} · ${x.game}`,
      ),
    ...state.events
      .filter((x) => x.guests.some((g) => g.card === card))
      .map(
        (x) =>
          `${labelDate(x.date)} · ${x.time} · ${x.title} · ${x.info || ''}`,
      ),
  ];
  const person = document.createElement('button');
  person.type = 'button';
  person.textContent = 'Ouvrir la fiche';
  person.onclick = () => openPerson(card);
  list.append(person);
  for (const line of lines) {
    const p = document.createElement('p');
    p.textContent = line;
    list.append(p);
  }
  if (lines.length === 1) {
    const p = document.createElement('p');
    p.textContent =
      'Aucune activité dans les 30 derniers jours ni inscription à venir.';
    list.append(p);
  }
}
$('lookup').oninput = clampSearch;
$('filterUsers').addEventListener('input', clampSearch, true);
function clampSearch(event) {
  const input = event.target;
  if (!api.demo && /^\d{8,}$/.test(input.value)) input.value = input.value.slice(0, 7);
  if (input === $('lookup')) search();
}
for (const b of document.querySelectorAll('[data-tab]'))
  b.onclick = () => {
    for (const x of document.querySelectorAll('[data-tab]')) {
      $(x.dataset.tab).hidden = x !== b;
      x.setAttribute('aria-current', String(x === b));
    }
    notice('');
  };
try {
  $('sector').value = localStorage.getItem('guichet-secteur') || 'Jeunesse';
} catch {}
$('sector').onchange = () => {
  try {
    localStorage.setItem('guichet-secteur', $('sector').value);
  } catch {}
  renderBoards();
  renderBoxSuggestions();
  calendar();
};
function renderBoxSuggestions(sector = $('editBoard')?.elements.sector.value || $('sector').value) {
  $('boxSuggestions').innerHTML = Object.entries(state.settings.boxes || {})
    .filter(([, box]) => box.sector === sector)
    .map(([code, box]) => `<option value="${esc(code)}" label="${esc(box.title)}"></option>`)
    .join('');
}
function boxCode(input, sector) {
  const value = input.value.trim();
  const boxes = state.settings.boxes || {};
  input.setCustomValidity('');
  // Les inventaires Jeunesse et Pop Zone peuvent partager un même code-barres.
  // Priorité au secteur courant pour éviter de sélectionner la boîte homonyme
  // de l'autre secteur après un scan ou une saisie du code physique.
  const matchesByCode = Object.entries(boxes).filter(([key, box]) =>
    box.sector === sector &&
    (key === value || box.sourceCode === value ||
      key === (sector === 'Jeunesse' ? 'ENF:' : 'POP:') + value),
  );
  if (matchesByCode.length === 1) return matchesByCode[0][0];
  if (matchesByCode.length > 1) {
    input.setCustomValidity('Plusieurs boîtes portent ce numéro dans ce secteur.');
    return value;
  }
  if (Object.hasOwn(boxes, value) && boxes[value].sector === sector) return value;
  const matchesByTitle = Object.entries(boxes).filter(([, box]) =>
    box.sector === sector && searchKey(box.title) === searchKey(value),
  );
  input.setCustomValidity(matchesByTitle.length > 1 ? 'Plusieurs boîtes portent ce titre. Choisissez leur numéro.' : '');
  return matchesByTitle.length === 1 ? matchesByTitle[0][0] : value;
}
$('board').elements.box.oninput = () => {
  const code = boxCode($('board').elements.box, $('sector').value);
  $('board').elements.boxTitle.value =
    state.settings.boxes?.[code]?.title ||
    'Boîte à compléter';
};
$('board').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target.elements,
    card = f.card.value.trim(),
    date = f.date.value,
    box = boxCode(f.box, $('sector').value);
  if (!f.box.reportValidity()) return;
  submit(
    e.target,
    'notice',
    'board.save',
    {
      card,
      date,
      sector: $('sector').value,
      box,
      kids: +f.kids.value,
      adults: +f.adults.value,
    },
    async () => {
      e.target.reset();
      if (date !== selectedDate) {
        month = new Date(date.slice(0, 7) + '-01T12:00:00');
        selectActivityDate(date);
      }
      f.date.value = selectedDate || day();
      notice('Consultation enregistrée.');
      await offerIdentity([card]);
      if (!$('personDialog').open) return f.card;
    },
    (result) => inverseAdd('board', result),
  );
};
function table(container, items, kind, description, edit) {
  const selectable = admin() && ['board', 'video'].includes(kind),
    search = (tableFilters[kind] || '').toLocaleLowerCase('fr');
  $(container).replaceChildren();
  const wrap = document.createElement('div');
  wrap.className = 'tableWrap';
  const table = document.createElement('table');
  table.innerHTML =
    '<thead><tr>' +
    (selectable ? '<th>Sélection</th>' : '') +
    '<th>Saisie</th><th>Actions</th></tr></thead>';
  const tbody = document.createElement('tbody');
  table.append(tbody);
  wrap.append(table);
  for (const item of items) {
    const label = description(item);
    if (!label.toLocaleLowerCase('fr').includes(search)) continue;
    const row = document.createElement('tr'),
      checkCell = document.createElement('td'),
      textCell = document.createElement('td'),
      actionCell = document.createElement('td');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = item.id;
    checkbox.dataset.kind = kind;
    checkbox.setAttribute('aria-label', 'Sélectionner ' + label);
    selectedRows[kind] ??= new Set();
    checkbox.checked = selectedRows[kind].has(item.id);
    checkbox.onchange = () => {
      if (checkbox.checked) selectedRows[kind].add(item.id);
      else selectedRows[kind].delete(item.id);
      updateBulkTools();
    };
    checkCell.append(checkbox);
    textCell.textContent = label;
    if (edit && may('edit')) {
      const b = document.createElement('button');
      b.textContent = 'Modifier / déplacer';
      b.onclick = () => edit(item);
      actionCell.append(b);
    }
    if (may('cancel') && (kind !== 'event' || may('events'))) {
      const b = document.createElement('button');
      b.textContent = 'Retirer';
      b.onclick = () => remove(kind, [item]);
      actionCell.append(b);
    }
    if (selectable) row.append(checkCell);
    row.append(textCell, actionCell);
    tbody.append(row);
  }
  if (tbody.children.length) $(container).append(wrap);
  else $(container).textContent = 'Aucune saisie.';
}
function renderBoards() {
  const allDates = !!tableFilters.boardAll;
  $('boardDay').setAttribute('aria-pressed', String(!allDates));
  $('boardAll').setAttribute('aria-pressed', String(allDates));
  table(
    'boards',
    state.boards.filter((x) => x.sector === $('sector').value && (allDates || x.date === selectedDate)),
    'board',
    (x) =>
      `${labelDate(x.date)} · ${cardLabel(x.card)} · Boîte ${x.box}${state.settings.boxes?.[x.box]?.title ? ' · ' + state.settings.boxes[x.box].title : ''} · ${x.kids} enf. + ${x.adults} ad. = ${x.kids + x.adults}`,
    editBoard,
  );
}
for (const [id, allDates] of [['boardDay', false], ['boardAll', true]]) {
  $(id).onclick = () => {
    tableFilters.boardAll = allDates;
    renderBoards();
  };
}
function editBoard(item) {
  modal(
    'Corriger la consultation',
    `<form id="editBoard"><div class="fields">${field('Carte', 'card', item.card, 'text', cardPattern)}${field('Numéro ou titre de boîte', 'box', item.box, 'text', 'required list="boxSuggestions"')}${field('Date', 'date', item.date, 'date', `required min="${day()}"`)}${select('Secteur', 'sector', ['Jeunesse', 'Pop Zone'], item.sector)}${field('Enfants', 'kids', item.kids, 'number', 'min="0" required')}${field('Adultes', 'adults', item.adults, 'number', 'min="0" required')}</div><p role="status" id="editMsg"></p><button>Enregistrer</button></form>`,
  );
  renderBoxSuggestions(item.sector);
  $('editBoard').elements.sector.onchange = (event) => renderBoxSuggestions(event.target.value);
  $('editBoard').elements.box.oninput = (event) => event.target.setCustomValidity('');
  $('editBoard').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target.elements,
      data = {
        ...item,
        card: f.card.value.trim(),
        box: boxCode(f.box, f.sector.value),
        date: f.date.value,
        sector: f.sector.value,
        kids: +f.kids.value,
        adults: +f.adults.value,
      };
    if (!f.box.reportValidity()) return;
    submit(
      e.target,
      'editMsg',
      'board.save',
      data,
      () => {
        $('modal').close();
        notice('Consultation corrigée.');
        return offerIdentity([data.card]);
      },
      (result) => ({
        action: 'board.save',
        data: { ...item, revision: record(result.ids[0]).revision },
      }),
    );
  };
}

// Jeux vidéo : tous les joueurs sont confirmés dans une seule transaction.
// Priorité des réglages : grille habituelle, jour de semaine, exception datée.
function station(post, date) {
  const p = state.settings.stations[post];
  return p
    ? {
        ...p,
        ...p.weekdays?.[new Date(date + 'T12:00:00').getDay()],
        ...p.exceptions?.[date],
      }
    : null;
}
const stationUse = {
  ZELDA: 'Exploration',
  PEACH: 'Course',
  MARIO: 'Multijoueur',
  ELLIE: 'Aventure',
  SACKBOY: 'Coopération',
  SPYRO: 'Solo',
};
function stationLabel(post, settings = state.settings) {
  const alias = settings.stations[post]?.alias ?? (Object.hasOwn(stationUse, post) ? stationUse[post] : '');
  return [post, alias].filter(Boolean).join(' · ');
}
function stationOptions(selected) {
  return Object.keys(state.settings.stations).map((post) =>
    `<option value="${esc(post)}" ${post === selected ? 'selected' : ''}>${esc(stationLabel(post))}</option>`,
  ).join('');
}
function playerRow(
  {
    card = '',
    age = '',
    ageUnit = 'ans',
    category = 'Enfant',
  } = {},
  ageFields = false,
) {
  return `<div class="player fields">${field('Carte', 'card', card, 'text', cardPattern)}<output name="known">${esc(nameOf(card))}</output>${ageFields ? select('Participant', 'category', ['Enfant', 'Adulte'], category) + field('Âge', 'age', age, 'number', 'required min="0" step="0.1"') + select('Unité', 'ageUnit', ['ans', 'mois'], ageUnit) : ''}<button type="button" class="removePlayer">Retirer cette personne</button></div>`;
}
function bindPlayers(form, ageFields = false) {
  form.querySelector('.addPlayer').onclick = () => {
    form
      .querySelector('.players')
      .insertAdjacentHTML('beforeend', playerRow({}, ageFields));
    bindRemovals(form);
  };
  bindRemovals(form);
}
function bindRemovals(form) {
  for (const b of form.querySelectorAll('.removePlayer'))
    b.onclick = () => {
      if (form.querySelectorAll('.player').length > 1)
        b.closest('.player').remove();
    };
}
function players(form) {
  return [...form.querySelectorAll('.player')].map((row) => {
    return {
      card: row.querySelector('[name=card]').value.trim(),
      companions: 0,
      ...(row.querySelector('[name=age]')
        ? {
            age: row.querySelector('[name=age]').value,
            ageUnit: row.querySelector('[name=ageUnit]').value,
            category: row.querySelector('[name=category]').value,
          }
        : {}),
    };
  });
}
const nowTime = () =>
  new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date());
const plusDays = (date, n) => {
  const d = new Date(date + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return iso(d);
};
// Au-delà de J+15, les agents doivent confirmer l’inscription anticipée.
const beyondHorizon = (date) => !admin() && date > plusDays(day(), 15);
function confirmHorizon(date) {
  return (
    !beyondHorizon(date) ||
    confirm(
      'Attention : cette animation se déroule au-delà des 15 prochains jours. Confirmer cette inscription anticipée ?',
    )
  );
}
function defaultSlot(slots, date) {
  const time = nowTime();
  return date === day()
    ? (
        slots.find((x) => x.slice(0, 5) <= time && x.slice(-5) > time) ||
        slots.find((x) => x.slice(0, 5) >= time) ||
        slots[slots.length - 1]
      )?.slice(0, 5)
    : slots[0]?.slice(0, 5);
}
// Réutiliser le formulaire JV pour une inscription et pour un déplacement.
function videoForm(moving = [], picked = {}) {
  const initial = moving[0] || { ...lastVideo, date: selectedDate >= day() ? selectedDate : day(), slot: '', ...picked },
    date = initial.date || day(),
    post = initial.post || Object.keys(state.settings.stations)[0];
  modal(
    moving.length ? 'Déplacer les joueurs' : 'Inscrire aux jeux vidéo',
    `<form id="vf"><div class="fields">${field('Jour', 'date', date, 'date', `required min="${day()}"`)}<label>Poste<select name="post" required>${stationOptions(post)}</select></label><label>Créneau<select name="slot" required></select></label><label>Jeu<select name="game" required></select></label></div><p id="videoInstruction"></p><div class="players">${(moving.length ? moving : [{}]).map((p) => playerRow(p)).join('')}</div><button type="button" class="addPlayer">Ajouter un joueur</button><p id="vfmsg" role="status"></p><div id="alternatives"></div><button class="primary">${moving.length ? 'Déplacer' : 'Inscrire'}</button></form>`,
  );
  const form = $('vf'),
    f = form.elements;
  bindPlayers(form);
  if (moving.length) {
    for (const input of form.querySelectorAll('.players input'))
      input.readOnly = true;
    form.querySelector('.addPlayer').hidden = true;
    for (const b of form.querySelectorAll('.removePlayer')) b.hidden = true;
  }
  function availability(reset = false) {
    const cfg = station(f.post.value, f.date.value);
    const current = f.slot.value;
    const closed =
      !cfg ||
      cfg.enabled === false ||
      state.settings.closedDates?.includes(f.date.value);
    const noGames = !cfg?.games?.length;
    form.querySelector('button.primary').disabled = closed || noGames;
    if (reset) {
      f.slot.innerHTML = opts(
        (closed ? [] : cfg.slots || []).map((s) => s.slice(0, 5)),
        initial.slot || defaultSlot(cfg?.slots || [], f.date.value) || current,
      );
    }
    const bookings = state.videos.filter(
      (x) =>
        x.date === f.date.value &&
        x.post === f.post.value &&
        x.slot === f.slot.value &&
        !moving.some((m) => m.id === x.id),
    );
    const remaining =
      cfg?.enabled === false ||
      state.settings.closedDates?.includes(f.date.value)
        ? 0
        : (cfg?.capacity || 0) - bookings.length;
    const shared = bookings[0]?.game,
      game = f.game.value || initial.game || '';
    const availableTitles = shared ? [shared] : cfg?.games || [];
    const videoMetadata = state.settings.videoCatalog || [];
    const gameOptions = availableTitles.map((title) => {
      const entry = videoMetadata.find((item) =>
        item.title === title && (!item.stations?.length || item.stations.includes(f.post.value)),
      );
      const label = entry
        ? `${title} · ${entry.ageMin ?? 8}+ · ${entry.maxPlayers || '?'} joueur(s)`
        : title;
      return `<option value="${esc(title)}" ${title === (shared || game) ? 'selected' : ''}>${esc(label)}</option>`;
    }).join('');
    f.game.innerHTML = '<option value="">Choisir un jeu</option>' + gameOptions;
    $('vfmsg').textContent = closed
      ? 'Jeux vidéo fermés pour ce poste à cette date. Choisir une date d’ouverture : mercredi, samedi, vacances scolaires Zone C ou exception administrative.'
      : noGames ? 'Aucun jeu configuré pour ce poste.'
      : remaining +
        ' place(s) disponible(s). ' +
        (shared ? 'Jeu en cours : ' + shared : '');
    $('videoInstruction').textContent = [
      (cfg?.slots || []).find((x) => x.startsWith(f.slot.value)) ||
        'Aucun créneau',
      cfg?.instruction || '',
    ]
      .filter(Boolean)
      .join(' · ');
    alternatives(form, moving);
    return remaining;
  }
  f.post.onchange = f.date.onchange = () => availability(true);
  f.slot.onchange = f.game.onchange = () => availability();
  form.addEventListener('input', () => alternatives(form, moving));
  availability(true);
  form.onsubmit = (e) => {
    e.preventDefault();
    const group = players(form),
      data = {
        date: f.date.value,
        post: f.post.value,
        slot: f.slot.value,
        game: f.game.value,
        ...(moving.length ? { rows: rows(moving) } : { players: group }),
      };
    submit(
      form,
      'vfmsg',
      moving.length ? 'video.move' : 'video.book',
      data,
      async () => {
        lastVideo = {
          date: data.date,
          post: data.post,
          slot: data.slot,
          game: data.game,
        };
        if (moving.length) {
          $('modal').close();
          notice('Joueurs déplacés.');
          return;
        }
        form.querySelector('.players').innerHTML = playerRow();
        bindRemovals(form);
        availability();
        $('vfmsg').textContent =
          'Inscription enregistrée. ' + $('vfmsg').textContent;
        notice('Inscription aux jeux vidéo enregistrée.');
        await offerIdentity(group.map((player) => player.card));
        if (!$('personDialog').open) return form.querySelector('[name=card]');
      },
      (result) =>
        moving.length
          ? {
              action: 'video.move',
              data: {
                date: moving[0].date,
                post: moving[0].post,
                slot: moving[0].slot,
                game: moving[0].game,
                rows: rows(result.ids.map(record).filter(Boolean)),
              },
            }
          : inverseAdd('video', result),
    );
  };
}
function alternatives(form, moving = []) {
  const f = form.elements,
    group = players(form),
    need = group.length,
    target = $('alternatives');
  target.replaceChildren();
  if (!f.game.value) return;
  let count = 0;
  for (const [post] of Object.entries(state.settings.stations))
    for (const range of station(post, f.date.value)?.slots || []) {
      const cfg = station(post, f.date.value),
        slot = range.slice(0, 5),
        bookings = state.videos.filter(
          (x) =>
            x.date === f.date.value &&
            x.post === post &&
            x.slot === slot &&
            !moving.some((m) => m.id === x.id),
        );
      if (
        (post === f.post.value && slot === f.slot.value) ||
        slot < f.slot.value ||
        cfg.enabled === false ||
        !cfg.games.includes(f.game.value) ||
        bookings.some((x) => x.game !== f.game.value) ||
        bookings.length + need > cfg.capacity
      )
        continue;
      if (count++ >= 5) break;
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `Autre possibilité : ${post} ${range}`;
      b.onclick = () => {
        f.post.value = post;
        f.post.onchange();
        f.slot.value = slot;
        f.slot.onchange();
      };
      target.append(b);
    }
}
$('addvideo').onclick = () => videoForm();
function editVideo(item) {
  const group = state.videos.filter((x) => x.group === item.group);
  modal(
    'Déplacer une inscription',
    `<p>${esc(cardLabel(item.card))} · ${esc(item.post)} · ${esc(item.slot)}</p><button id="moveOne">Cette personne</button><button id="moveGroup">Tout le groupe (${group.length})</button>`,
  );
  $('moveOne').onclick = () => videoForm([item]);
  $('moveGroup').onclick = () => videoForm(group);
}

// Calendrier mensuel et séances récurrentes.
function calendar() {
  $('month').textContent = month.toLocaleDateString('fr-FR', {
    month: 'long',
    year: 'numeric',
  });
  const grid = $('calendar');
  grid.innerHTML = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim']
    .map((d) => '<b>' + d + '</b>')
    .join('');
  for (let i = 0; i < (month.getDay() + 6) % 7; i++)
    grid.append(document.createElement('span'));
  for (
    let n = 1;
    n <= new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    n++
  ) {
    const date = iso(new Date(month.getFullYear(), month.getMonth(), n)),
      summaries = calendarSummaries(date),
      b = document.createElement('button');
    b.className =
      'day' + (date === day() ? ' today' : '') + (summaries.length ? ' busy' : '');
    b.dataset.date = date;
    b.setAttribute('aria-pressed', String(date === selectedDate));
    if (activeTab === 'ani' && beyondHorizon(date)) {
      b.classList.add('beyondHorizon');
      b.title = 'Au-delà de J+15 : confirmation nécessaire pour inscrire';
    }
    b.textContent = n;
    // Le nom reprend d’abord le texte affiché, dans l’ordre, pour la commande
    // vocale (WCAG 2.5.3), puis précise le mois, l’année et le jour de la semaine.
    const when = new Date(date + 'T12:00:00');
    b.setAttribute(
      'aria-label',
      [n, ...summaries].join(' · ') +
        (summaries.length ? ' · ' : ' ') +
        when.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) +
        ', ' +
        when.toLocaleDateString('fr-FR', { weekday: 'long' }),
    );
    for (const summary of summaries) {
      const s = document.createElement('small');
      s.textContent = summary;
      // L’espace, invisible avant un bloc, sépare les mots pour les outils.
      b.append(' ', s);
    }
    b.onclick = () => selectActivityDate(date, true);
    b.onkeydown = (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[
        e.key
      ];
      if (step) {
        e.preventDefault();
        const d = new Date(date + 'T12:00:00');
        d.setDate(d.getDate() + step);
        month = new Date(d.getFullYear(), d.getMonth(), 1);
        calendar();
        document.querySelector(`[data-date="${iso(d)}"]`)?.focus();
      }
    };
    grid.append(b);
  }
}
function calendarSummaries(date) {
  if (activeTab === 'ani') return state.events.filter((event) => event.date === date).map((event) => event.title);
  if (activeTab === 'soc') {
    const count = state.boards.filter((board) => board.date === date && board.sector === $('sector').value).length;
    return count ? [count + ' consultation(s)'] : [];
  }
  const count = state.videos.filter((video) => video.date === date).length;
  if (count) return [count + ' réservation(s)'];
  const open = !state.settings.closedDates?.includes(date) &&
    Object.keys(state.settings.stations).some((post) => {
      const config = station(post, date);
      return config.enabled !== false && config.slots.length && config.games.length;
    });
  return open ? ['Créneaux ouverts'] : [];
}
function selectActivityDate(date, open = false) {
  selectedDate = date;
  calendar();
  if (open && activeTab === 'soc') tableFilters.boardAll = false;
  renderBoards();
  if (open && activeTab === 'vid') tableFilters.videoToday = true;
  renderVideoPlanning();
  $('board').elements.date.value = date >= day() ? date : day();
  $('board').hidden = date < day();
  if (open && activeTab === 'ani') openDay(date);
}
$('prev').onclick = () => {
  month.setMonth(month.getMonth() - 1);
  calendar();
};
$('next').onclick = () => {
  month.setMonth(month.getMonth() + 1);
  calendar();
};
$('now').onclick = () => {
  month = new Date(day().slice(0, 7) + '-01T12:00:00');
  selectActivityDate(day());
};
function openDay(date) {
  modal(
    labelDate(date),
    '<div id="agenda"></div><button id="new">Ajouter une animation</button>',
  );
  for (const ev of state.events.filter((e) => e.date === date)) {
    const b = document.createElement('button');
    b.textContent = ev.time + ' · ' + ev.title;
    b.onclick = () => detailEvent(ev.id);
    $('agenda').append(b);
  }
  $('new').hidden = !may('events') || date < day();
  $('new').onclick = () => editEvent({ date });
}
function editEvent(ev = {}, duplicate = false) {
  const previous = state.events.filter(
    (x) => x.id === ev.id || (ev.group && x.group === ev.group && !x.exception),
  );
  const defaults = state.settings;
  modal(
    duplicate
      ? 'Dupliquer la séance'
      : ev.id
        ? 'Modifier la séance'
        : 'Nouvelle animation',
    `<form id="af"><div class="fields">
 ${field('Titre', 'title', ev.title || '', 'text', 'required')}${select('Type d’animation (facultatif)', 'eventType', ['', ...(defaults.eventTypes || [])], ev.eventType || '')}${field('Jour', 'date', ev.date || day(), 'date', `required min="${day()}"`)}${field('Heure de début', 'time', ev.time || nowTime(), 'time', 'required')}${field('Heure de fin', 'endTime', ev.endTime || addHour(nowTime()), 'time', 'required')}${select('Salle (facultative)', 'room', ['', 'Créazone', 'Salle JV'], ev.room || '')}${field('Renseignements', 'info', ev.info || '')}${field('Intervenant ou référent', 'referent', ev.referent || '')}${field('Public', 'audience', ev.audience || '')}${field('Âge minimum (ans)', 'minAge', ev.minAge ?? '', 'number', 'min="0" step="0.1"')}${field('Âge maximum (ans)', 'maxAge', ev.maxAge ?? '', 'number', 'min="0" step="0.1"')}${select('Mode', 'mode', ['inscription', 'libre'], ev.mode || 'inscription')}${field('Nombre maximal de participants (facultatif)', 'cap', ev.cap ?? '', 'number', 'min="1"')}</div><label>Texte d’annonce<textarea name="announcement" rows="3">${esc(ev.announcement || '')}</textarea></label>${field('Lien vers un visuel facultatif', 'image', ev.image || '', 'url')}
 ${ev.id && !duplicate ? select('Portée de la modification', 'scope', ['one', 'following', 'all'], 'one') : field('Nombre de séances (1 à 52)', 'repeat', 1, 'number', 'required min="1" max="52"') + select('Récurrence', 'frequency', ['week', 'month'], 'week') + field('Tous les', 'repeatEvery', 1, 'number', 'required min="1" max="12"')}
 <p id="seriesPreview"></p><p id="afmsg" role="status"></p><button class="primary">Enregistrer</button></form>`,
  );
  const form = $('af'),
    f = form.elements;
  if (f.scope)
    f.scope.querySelector('[value=all]').textContent =
      'Cette séance et les séances à venir';
  f.eventType.options[0].textContent = 'Non renseigné';
  f.eventType
    .closest('label')
    .insertAdjacentHTML(
      'beforeend',
      '<small>Sert à classer les séances et à filtrer les statistiques.</small>',
    );
  if (!ev.id || duplicate) {
    form.insertAdjacentHTML(
      'afterbegin',
      '<div class="templatePicker">' +
        select('Partir d’un modèle', 'template', [''], '') +
        '<small>' +
        'Le modèle remplit les paramètres de la séance. Les modèles se gèrent dans Administration → Animations.' +
        '</small></div>',
    );
    updateTemplateChoices(form);
    f.template.onchange = () => {
      const model = state.settings.eventTemplates?.[f.template.value];
      if (model) {
        for (const [k, v] of Object.entries(model))
          if (f[k])
            f[k].value = k === 'count' ? (v ? 'oui' : 'non') : (v ?? '');
      }
    };
  }
  function preview() {
    const scope = f.scope?.value || 'one',
      affected = state.events.filter(
        (x) =>
          x.id === ev.id ||
          (ev.group &&
            x.group === ev.group &&
            !x.exception &&
            x.date >= day() &&
            (scope === 'all' || (scope === 'following' && x.date >= ev.date))),
      );
    $('seriesPreview').textContent =
      ev.id && !duplicate
        ? `${affected.length} séance(s) et ${affected.reduce((n, e) => n + e.guests.length, 0)} inscription(s) concernées. Les exceptions sont préservées.`
        : '';
  }
  if (f.scope) f.scope.onchange = preview;
  preview();
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.count = true;
    for (const k of ['cap', 'minAge', 'maxAge'])
      data[k] = data[k] === '' ? null : +data[k];
    if (ev.id && !duplicate) {
      data.id = ev.id;
      data.revision = ev.revision;
    } else data.repeat = +f.repeat.value;
    if (
      ev.id &&
      !duplicate &&
      !confirm($('seriesPreview').textContent + ' Enregistrer ?')
    )
      return;
    submit(
      form,
      'afmsg',
      'event.save',
      data,
      (result) => {
        month = new Date(data.date.slice(0, 7) + '-01T12:00:00');
        calendar();
        detailEvent(result.ids[0]);
        notice('Séance enregistrée.');
      },
      (result) =>
        ev.id && !duplicate
          ? {
              action: 'event.undo',
              data: {
                events: previous
                  .filter((x) => result.ids.includes(x.id))
                  .map((x) => ({
                    ...x,
                    revision: record(x.id).revision,
                    scope: 'one',
                    restoreException: !!x.exception,
                  })),
              },
            }
          : inverseAdd('event', result),
    );
  };
}
// Proposer les séances chronologiques sans passer par le calendrier.
function quickRegistration() {
  const events = state.events
    .filter((e) => e.mode === 'inscription' && e.date >= day())
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.time.localeCompare(b.time) ||
        a.title.localeCompare(b.title, 'fr'),
    );
  modal(
    'Inscription rapide à une animation',
    `<form id="quickGuest"><label>Animation (ordre chronologique)<select name="eventId" required><option value="">Choisir une séance</option>${events.map((e) => `<option value="${esc(e.id)}" ${e.cap && occupied(e) >= e.cap ? 'disabled' : ''}>${esc(labelDate(e.date) + ' · ' + e.time + ' · ' + e.title + ' · ' + e.room + ' · ' + (e.cap ? Math.max(0, e.cap - occupied(e)) + ' place(s) libre(s)' : 'sans jauge'))}</option>`).join('')}</select></label><p id="quickInfo">Les animations en entrée libre se comptent depuis leur séance. Les séances complètes sont indiquées dans la liste.</p><div class="players">${playerRow({}, true)}</div><button type="button" class="addPlayer">Ajouter une personne</button><p>La carte retrouve l’identité connue. Une fiche nouvelle pourra être complétée après l’inscription.</p><p id="quickMsg" role="status"></p><button class="primary">Inscrire</button></form>`,
  );
  const form = $('quickGuest'),
    choice = form.elements.eventId;
  bindPlayers(form, true);
  choice.onchange = () => {
    const ev = state.events.find((e) => e.id === choice.value);
    $('quickInfo').textContent = ev
      ? 'Une carte et un âge par personne.' +
        (beyondHorizon(ev.date)
          ? ' Au-delà de J+15 : une confirmation sera demandée.'
          : '')
      : '';
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const ev = state.events.find((x) => x.id === choice.value);
    if (!ev || ev.mode !== 'inscription' || ev.date < day()) {
      $('quickMsg').textContent =
        'Séance indisponible. Choisir une autre animation.';
      return;
    }
    if (!confirmHorizon(ev.date)) return;
    const group = players(form);
    submit(
      form,
      'quickMsg',
      'guest.book',
      { eventId: ev.id, players: group, confirmEarly: beyondHorizon(ev.date) },
      () => {
        $('modal').close();
        notice('Inscription à « ' + ev.title + ' » enregistrée.');
        return offerIdentity(group.map((player) => player.card));
      },
      (result) => inverseAdd('guest', result),
    );
  };
  if (!events.length)
    $('quickMsg').textContent = 'Aucune séance sur inscription à venir.';
}
function occupied(ev) {
  return ev.mode === 'libre'
    ? ev.counts.reduce((n, c) => n + c.kids + c.adults, 0)
    : ev.guests.length;
}
function detailEvent(id) {
  const ev = state.events.find((x) => x.id === id);
  if (!ev) {
    notice('Séance absente ou supprimée.');
    return;
  }
  selectedEvent = id;
  modal(
    ev.title,
    `<p>${esc(labelDate(ev.date) + ' · ' + ev.time + (ev.endTime ? '–' + ev.endTime : '') + ' · ' + (ev.room || '') + ' · ' + (ev.info || ''))}</p><p>${esc([ev.referent, ev.audience, ev.minAge != null ? 'À partir de ' + ev.minAge + ' ans' : '', ev.maxAge != null ? 'Jusqu’à ' + ev.maxAge + ' ans' : ''].filter(Boolean).join(' · '))}</p><p>${esc(ev.announcement || '')}</p>${safeLink(ev.image) ? `<p><a href="${esc(safeLink(ev.image))}" target="_blank" rel="noopener noreferrer">Voir le visuel ↗</a></p>` : ''}<p id="eventPlaces">${occupied(ev)}${ev.cap ? ' / ' + ev.cap : ''} personne(s) · une carte par personne</p><div id="guests"></div>
 ${ev.mode === 'libre' ? `<form id="freeCount"><div class="fields">${field('Enfants', 'kids', 0, 'number', 'min="0" required')}${field('Adultes', 'adults', 0, 'number', 'min="0" required')}</div><p id="guestmsg" role="status"></p><button>Ajouter le comptage</button></form>` : `<form id="guest"><div class="players">${playerRow({}, true)}</div><button type="button" class="addPlayer">Ajouter une personne</button><p id="guestmsg" role="status"></p><button class="primary">Inscrire le groupe</button></form>`}
 <div class="actions"><button id="change">Modifier</button><button id="duplicate">Dupliquer</button><button id="remove">Supprimer la séance</button></div>`,
  );
  renderGuests(ev);
  for (const id of ['change', 'duplicate', 'remove'])
    $(id).hidden = !may('events');
  $('change').onclick = () => editEvent(ev);
  $('duplicate').onclick = () => editEvent(ev, true);
  $('remove').onclick = () => removeSeries(ev);
  if (ev.mode === 'libre') {
    $('freeCount').onsubmit = (e) => {
      e.preventDefault();
      const f = e.target.elements;
      if (!confirmHorizon(ev.date)) return;
      submit(
        e.target,
        'guestmsg',
        'count.add',
        {
          eventId: id,
          kids: +f.kids.value,
          adults: +f.adults.value,
          confirmEarly: beyondHorizon(ev.date),
        },
        () => {
          detailEvent(id);
          notice('Comptage enregistré.');
        },
        (result) => inverseAdd('count', result),
      );
    };
    return;
  }
  const form = $('guest');
  bindPlayers(form, true);
  if (beyondHorizon(ev.date))
    $('guestmsg').textContent =
      'Au-delà de J+15 : une confirmation sera demandée.';
  form.onsubmit = (e) => {
    e.preventDefault();
    const group = players(form);
    if (!confirmHorizon(ev.date)) return;
    submit(
      form,
      'guestmsg',
      'guest.book',
      { eventId: id, players: group, confirmEarly: beyondHorizon(ev.date) },
      () => {
        detailEvent(id);
        notice('Personne inscrite.');
        return offerIdentity(group.map((player) => player.card));
      },
      (result) => inverseAdd('guest', result),
    );
  };
}
function renderGuests(ev) {
  table(
    'guests',
    ev.mode === 'libre' ? ev.counts : ev.guests,
    ev.mode === 'libre' ? 'count' : 'guest',
    (g) =>
      ev.mode === 'libre'
        ? `${g.kids} enfants + ${g.adults} adultes`
        : cardLabel(g.card) +
          (g.category ? ' · ' + g.category : '') +
          (Number.isFinite(+g.age) && g.age !== '' && g.age != null ? ` · ${g.age} ${g.ageUnit || 'ans'}` : ''),
    ev.mode === 'libre' ? null : moveGuest,
  );
}
function moveGuest(item) {
  const group = state.events
    .flatMap((e) => e.guests)
    .filter((g) => g.group === item.group);
  modal(
    'Déplacer des participants',
    `<form id="moveGuest"><label>Séance de destination<select name="eventId">${state.events
      .filter((e) => e.mode !== 'libre')
      .map(
        (e) =>
          `<option value="${esc(e.id)}" ${e.id === item.eventId ? 'selected' : ''}>${esc(labelDate(e.date) + ' · ' + e.time + ' · ' + e.title)}</option>`,
      )
      .join(
        '',
      )}</select></label>${select('Participants', 'scope', ['Cette personne', 'Tout le groupe'], 'Cette personne')}<p id="moveMsg" role="status"></p><button>Déplacer</button></form>`,
  );
  $('moveGuest').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target.elements,
      selected = f.scope.value === 'Tout le groupe' ? group : [item],
      target = state.events.find((e) => e.id === f.eventId.value);
    if (!confirmHorizon(target.date)) return;
    submit(
      e.target,
      'moveMsg',
      'guest.move',
      {
        eventId: f.eventId.value,
        rows: rows(selected),
        confirmEarly: beyondHorizon(target.date),
      },
      () => detailEvent(f.eventId.value),
    );
  };
}

// Administration partagée, avec contrôle de révision et protection des réservations.
function configList(post) {
  $('editPost').innerHTML =
    stationOptions(post) +
    '<option value="">Ajouter un poste</option>';
  readConfig();
}
$('openAdmin').onclick = () => {
  if (!admin()) return;
  $('settings').hidden = !$('settings').hidden;
  $('users').hidden = true;
  configList(Object.keys(state.settings.stations)[0]);
};
$('editPost').onchange = readConfig;
function readConfig() {
  const form = $('config'),
    f = form.elements,
    key = $('editPost').value,
    p = state.settings.stations[key],
    cfg = state.settings;
  form.dataset.revision = state.settingsRevision;
  form.dataset.postKey = key;
  delete form.dataset.operation;
  delete form.dataset.dirty;
  delete form.dataset.exceptionDirty;
  delete form.dataset.exceptionRemove;
  delete form.dataset.editDate;
  delete form.dataset.editWeekday;
  delete form.dataset.gridDirty;
  f.postName.value = key;
  f.postAlias.value = p?.alias ?? (Object.hasOwn(stationUse, key) ? stationUse[key] : '');
  f.postName.readOnly = false;
  f.postName.maxLength = 50;
  f.capacity.value = p?.capacity || 1;
  f.weekday.value = 'default';
  f.weekday.disabled = !p;
  f.games.value = p?.games.join('\n') || '';
  f.slots.value = p?.slots.join('\n') || '';
  f.manageEvents.checked = !!cfg.manageEvents;
  f.enabled.checked = p?.enabled !== false;
  f.instruction.value = p?.instruction || '';
  f.exceptionDate.value = '';
  f.exceptionClosed.checked = false;
  f.exceptionSlots.value = '';
  f.exceptionGames.value = '';
  f.closedDates.value = (cfg.closedDates || []).join('\n');
  for (const k of ['edit', 'cancel', 'templates'])
    f['permission-' + k].checked =
      cfg.permissions?.[k] ?? ['edit', 'cancel'].includes(k);
  $('configMsg').textContent = '';
  f.eventTypes.value = (cfg.eventTypes || []).join('\n');
  f.boxCode.value = '';
  f.boxTitle.value = '';
  f.boxSector.value = 'Jeunesse';
  f.weekday.onchange = () => {
    const before = form.dataset.editWeekday || 'default';
    if (form.dataset.gridDirty && !confirm('Abandonner les modifications de cette grille ?')) {
      f.weekday.value = before;
      return;
    }
    form.dataset.editWeekday = f.weekday.value;
    delete form.dataset.gridDirty;
    const grid = { ...p, ...p?.weekdays?.[f.weekday.value] };
    f.capacity.value = grid.capacity;
    f.games.value = grid.games.join('\n');
    f.slots.value = grid.slots.join('\n');
    f.enabled.checked = grid.enabled !== false;
    f.instruction.value = grid.instruction || '';
    refreshAdminEditors();
  };
  f.exceptionDate.onchange = () => {
    if (form.dataset.exceptionDirty && !confirm('Abandonner les modifications de cette date ?')) {
      f.exceptionDate.value = form.dataset.editDate || '';
      return;
    }
    form.dataset.editDate = f.exceptionDate.value;
    delete form.dataset.exceptionDirty;
    delete form.dataset.exceptionRemove;
    const ex = p?.exceptions?.[f.exceptionDate.value] || {};
    const effective = station(key, f.exceptionDate.value);
    f.exceptionClosed.checked = effective?.enabled === false;
    f.exceptionSlots.value = ex.slots?.join('\n') || '';
    f.exceptionGames.value = ex.games?.join('\n') || '';
    if (f.exceptionDate.value) adminWeek = mondayOf(f.exceptionDate.value);
    $('removeDateException').hidden = !p?.exceptions?.[f.exceptionDate.value];
    refreshAdminEditors();
  };
  if ($('adminTabs')) {
    refreshAdminEditors();
    readBoxList();
    applyAdminPanel();
  }
}
const lines = (text) => [
  ...new Set(
    text
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];
$('config').onsubmit = (e) => {
  e.preventDefault();
  if (!admin()) return;
  const form = e.target,
    f = form.elements,
    cfg = structuredClone(state.settings),
    source = form.dataset.postKey || '',
    key = f.postName.value.trim();
  let renamePost;
  if (adminSection === 'postes') {
    if (
      !key ||
      key.length > 50 ||
      ['__proto__', 'constructor', 'prototype'].includes(key)
    ) {
      $('configMsg').textContent =
        'Choisir un nom de poste de 1 à 50 caractères.';
      return;
    }
    if (
      Object.keys(cfg.stations).some(
        (k) =>
          k !== source &&
          k.toLocaleLowerCase('fr') === key.toLocaleLowerCase('fr'),
      )
    ) {
      $('configMsg').textContent =
        'Ce nom est déjà utilisé par un autre poste.';
      return;
    }
    let p = {
      ...cfg.stations[source],
      capacity: +f.capacity.value,
      games: lines(f.games.value),
      slots: lines(f.slots.value)
        .map((s) => s.replace(/\s*[-–]\s*/g, '–'))
        .sort(),
      enabled: f.enabled.checked,
      instruction: f.instruction.value.trim(),
    };
    if (f.weekday.value !== 'default') {
      const base = cfg.stations[source];
      p = {
        ...base,
        weekdays: {
          ...base.weekdays,
          [f.weekday.value]: {
            capacity: p.capacity,
            games: p.games,
            slots: p.slots,
            enabled: p.enabled,
            instruction: p.instruction,
          },
        },
      };
    }
    if (f.exceptionDate.value && form.dataset.exceptionDirty) {
      p.exceptions = { ...p.exceptions };
      if (form.dataset.exceptionRemove) delete p.exceptions[f.exceptionDate.value];
      else p.exceptions[f.exceptionDate.value] = {
        enabled: !f.exceptionClosed.checked,
        ...(f.exceptionSlots.value.trim()
          ? {
              slots: lines(f.exceptionSlots.value)
                .map((s) => s.replace(/\s*[-–]\s*/g, '–'))
                .sort(),
            }
          : {}),
        ...(f.exceptionGames.value.trim()
          ? { games: lines(f.exceptionGames.value) }
          : {}),
      };
    }
    if (source && source !== key) {
      renamePost = { source, target: key };
      delete cfg.stations[source];
    }
    const alias = f.postAlias.value.trim();
    if (p.alias !== undefined || alias !== (stationUse[key] || '')) p.alias = alias;
    cfg.stations[key] = p;
    cfg.closedDates = lines(f.closedDates.value);
  } else if (adminSection === 'animations') {
    cfg.eventTypes = lines(f.eventTypes.value);
  } else if (adminSection === 'acces') {
    cfg.manageEvents = f.manageEvents.checked;
    cfg.permissions = {
      ...cfg.permissions,
      edit: f['permission-edit'].checked,
      cancel: f['permission-cancel'].checked,
      bulk: false,
      export: false,
      templates: f['permission-templates'].checked,
    };
  } else if (adminSection === 'societe') {
    const code = f.boxCode.value.trim();
    if (!code || !f.boxTitle.value.trim()) {
      $('configMsg').textContent =
        'Renseigner le numéro et le titre de la boîte.';
      return;
    }
    if (['__proto__', 'constructor', 'prototype'].includes(code)) {
      $('configMsg').textContent = 'Choisir un autre numéro de boîte.';
      return;
    }
    cfg.boxes = {
      ...cfg.boxes,
      [code]: { title: f.boxTitle.value.trim(), sector: f.boxSector.value },
    };
  }
  const closing =
    adminSection === 'postes'
      ? state.videos.filter((a) => {
          if (a.date < day()) return false;
          const post = renamePost && a.post === source ? key : a.post,
            base = cfg.stations[post],
            next = {
              ...base,
              ...base?.weekdays?.[new Date(a.date + 'T12:00:00').getDay()],
              ...base?.exceptions?.[a.date],
            };
          return next.enabled === false || cfg.closedDates.includes(a.date);
        })
      : [];
  if (
    closing.length &&
    !confirm(
      'Êtes-vous sûr de fermer ? ' +
        closing.length +
        ' réservation(s) seront retirées et placées dans la corbeille.',
    )
  )
    return;
  const section = adminSection,
    box = f.boxCode.value.trim();
  submit(
    form,
    'configMsg',
    'config.save',
    {
      settings: cfg,
      revision: +form.dataset.revision,
      forceClose: closing.length > 0,
      ...(renamePost ? { renamePost } : {}),
    },
    () => {
      configList(adminSection === 'postes' ? key : source);
      if (section === 'societe') {
        readBoxList(box);
        loadBox(box);
      }
      notice('Réglages partagés enregistrés.');
      $('configMsg').textContent = renamePost
        ? 'Poste renommé. Ses réservations actives et en corbeille suivent le nouveau nom.'
        : 'Réglages « ' +
          adminLabels[section] +
          ' » enregistrés pour tous les postes.';
    },
  );
};

$('mergeUser').onclick = () => {
  const source = $('personForm').elements.card.value;
  modal(
    'Remplacement de carte — aperçu',
    `<form id="merge"><p>Fiche source : ${esc(cardLabel(source))}. L’identité de la fiche cible est conservée. Aucun rapprochement automatique sur le nom.</p><label>Carte cible<select name="target">${Object.values(
      people,
    )
      .filter((p) => p.carte !== source)
      .map(
        (p) =>
          `<option value="${esc(p.carte)}">${esc(cardLabel(p.carte))}</option>`,
      )
      .join(
        '',
      )}</select></label><div id="mergePreview"></div><p>L’ancienne carte sera désactivée. L’annulation est possible aujourd’hui tant que les fiches et les activités transférées n’ont pas été modifiées.</p><p id="mergeMsg" role="status"></p><button>Confirmer la fusion</button></form>`,
  );
  const form = $('merge'),
    f = form.elements;
  function preview() {
    const sourceRows = [
      ...state.boards,
      ...state.videos,
      ...state.events.flatMap((e) => e.guests),
    ].filter((x) => x.card === source);
    const targetRows = [
      ...state.boards,
      ...state.videos,
      ...state.events.flatMap((e) => e.guests),
    ].filter((x) => x.card === f.target.value);
    $('mergePreview').textContent =
      `${sourceRows.length} activité(s) source à transférer ; ${targetRows.length} activité(s) déjà liées à la cible. ` +
      sourceRows
        .map(
          (x) => labelDate(x.date) + ' · ' + (x.post || x.box || 'Animation'),
        )
        .join(' / ');
  }
  f.target.onchange = preview;
  preview();
  form.onsubmit = (e) => {
    e.preventDefault();
    if (
      !f.target.value ||
      !confirm($('mergePreview').textContent + ' Fusionner ces deux fiches ?')
    )
      return;
    const operation = form.dataset.operation || crypto.randomUUID();
    form.dataset.operation = operation;
    submit(
      form,
      'mergeMsg',
      () => api.merge(source, f.target.value, operation),
      null,
      async () => {
        $('modal').close();
        await openPerson(f.target.value);
        $('undoMerge').hidden = false;
        $('undoMerge').dataset.operation = operation;
        $('undoMerge').dataset.source = source;
        $('undoMerge').dataset.target = f.target.value;
        notice('Fusion effectuée.');
      },
    );
  };
};
$('undoMerge').onclick = async () => {
  const b = $('undoMerge'),
    source = b.dataset.source;
  if (
    await submit(
      $('personForm'),
      'personMsg',
      () => api.merge(source, b.dataset.target, b.dataset.operation, true),
      null,
      () => {
        b.hidden = true;
        notice('Fusion annulée.');
      },
    )
  )
    await openPerson(source);
};

// Sélections et corrections groupées.
function selected(kind, list) {
  const ids = [
    ...document.querySelectorAll(`input[data-kind="${kind}"]:checked`),
  ].map((x) => x.value);
  return list.filter((x) => ids.includes(x.id));
}
for (const [suffix, kind] of [
  ['soc', 'board'],
  ['vid', 'video'],
])
  $('filter-' + suffix).oninput = (e) => {
    tableFilters[kind] = e.target.value;
    render();
  };
function safeLink(url) {
  try {
    const parsed = new URL(url);
    return ['https:', 'http:'].includes(parsed.protocol) ? url : null;
  } catch {
    return null;
  }
}
function render() {
  userList();
  renderBoxSuggestions();
  renderBoards();
  renderVideoPlanning();
  table(
    'videos',
    state.videos,
    'video',
    (x) =>
      `${labelDate(x.date)} · ${x.slot}–${x.end} · ${x.post} · ${cardLabel(x.card)} · ${x.game} · 1 joueur`,
    editVideo,
  );
  updateBulkTools();
  calendar();
  renderTrash();
  renderPending();
  search();
  $('openAdmin').hidden = !may('templates');
  $('openStats').hidden = !admin();
  if (
    !admin() &&
    (activeTab === 'stats' || (activeTab === 'settings' && !may('templates')))
  )
    activateTab('vid');
  applyAdminPanel();
  renderTemplates();
  if (!admin()) {
    $('statsTable').replaceChildren();
    scrollableByKeyboard($('statsTable'), false);
    $('statsSummary').textContent = '';
    statsRows = [];
  }
  table(
    'eventsTable',
    state.events,
    'event',
    (e) =>
      `${labelDate(e.date)} · ${e.time} · ${e.title}${e.eventType ? ' · ' + e.eventType : ''} · ${e.room || ''} · ${e.info || ''} · ${occupied(e)} place(s)`,
    may('events') ? editEvent : null,
  );
  $('bulkBoard').hidden = !may('bulk');
  $('bulkVideo').hidden = !admin();
  $('mergeUser').hidden = !admin() || !$('personForm').elements.card.readOnly;
  $('totals').textContent =
    (state.totals || [])
      .map(
        (t) =>
          `${labelDate(t.jour)} · ${t.activite} ${t.secteur} : ${t.passages} passage(s), ${t.personnes} personnes`,
      )
      .join(' | ') || 'Aucun jour clôturé.';
  if ($('modal').open && $('af')?.elements.template)
    updateTemplateChoices($('af'), $('af').elements.template.value);
  if ($('modal').open && $('guests') && selectedEvent) {
    const ev = state.events.find((x) => x.id === selectedEvent);
    if (ev) {
      renderGuests(ev);
      $('eventPlaces').textContent =
        `${occupied(ev)}${ev.cap ? ' / ' + ev.cap : ''} place(s)`;
    }
  }
}
$('filter-ani').oninput = (e) => {
  tableFilters.event = e.target.value;
  render();
};

$('bulkVideo').onclick = () => {
  const items = selected('video', state.videos);
  if (!items.length) {
    notice('Sélectionner des inscriptions.');
    return;
  }
  videoForm(items);
};
$('bulkBoard').onclick = () => {
  const items = selected('board', state.boards);
  if (!items.length) {
    notice('Sélectionner des consultations.');
    return;
  }
  modal(
    'Corriger la sélection',
    `<form id="bulk"><p>${items.length} consultation(s). Les champs vides conservent la valeur actuelle.</p><div class="fields">${field('Nouvelle date', 'date', '', 'date', `min="${day()}"`)}${select('Nouveau secteur', 'sector', ['', 'Jeunesse', 'Pop Zone'], '')}${field('Enfants', 'kids', '', 'number', 'min="0"')}${field('Adultes', 'adults', '', 'number', 'min="0"')}</div><p id="bulkMsg" role="status"></p><button>Confirmer tout le lot</button></form>`,
  );
  $('bulk').onsubmit = (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const commands = items.map((x) => ({
      action: 'board.save',
      data: {
        ...x,
        ...Object.fromEntries(
          ['date', 'sector', 'kids', 'adults']
            .filter((k) => f[k].value !== '')
            .map((k) => [
              k,
              ['kids', 'adults'].includes(k) ? +f[k].value : f[k].value,
            ]),
        ),
      },
    }));
    if (
      !confirm(
        'Confirmer la correction de ' + items.length + ' consultation(s) ?',
      )
    )
      return;
    submit(
      e.target,
      'bulkMsg',
      'batch',
      { commands },
      () => {
        $('modal').close();
        notice('Sélection corrigée en entier.');
      },
      () => ({
        action: 'batch',
        data: {
          commands: items.map((x) => ({
            action: 'board.save',
            data: { ...x, revision: record(x.id)?.revision || x.revision + 1 },
          })),
        },
      }),
    );
  };
};
function removeSeries(ev) {
  modal(
    'Supprimer une séance ou une série',
    `<form id="removeSeries">${select('Portée', 'scope', ['one', 'following', 'all'], 'one')}<p id="removePreview"></p><p id="removeMsg" role="status"></p><button>Mettre à la corbeille</button></form>`,
  );
  const form = $('removeSeries');
  let affected = [];
  function preview() {
    const scope = form.elements.scope.value;
    affected = state.events.filter(
      (x) =>
        x.id === ev.id ||
        (ev.group &&
          x.group === ev.group &&
          (scope === 'all' || (scope === 'following' && x.date >= ev.date))),
    );
    $('removePreview').textContent =
      affected.length +
      ' séance(s) et ' +
      affected.reduce((n, e) => n + e.guests.length, 0) +
      ' inscription(s) concernées.';
  }
  form.elements.scope.onchange = preview;
  preview();
  form.onsubmit = (e) => {
    e.preventDefault();
    if (!confirm($('removePreview').textContent + ' Continuer ?')) return;
    submit(
      form,
      'removeMsg',
      'event.remove',
      { rows: rows(affected) },
      (result) => {
        $('modal').close();
        notice('Séances placées dans la corbeille.');
      },
      (result) => ({
        action: 'event.restore',
        data: { rows: rows(result.ids.map(record)) },
      }),
    );
  };
}
function addHour(time) {
  const n = Math.min(1439, +time.slice(0, 2) * 60 + +time.slice(3) + 60);
  return (
    String(Math.floor(n / 60)).padStart(2, '0') +
    ':' +
    String(n % 60).padStart(2, '0')
  );
}
let activeTab = 'vid',
  statsRows = [];
function activateTab(tab) {
  if (
    (tab === 'stats' && !admin()) ||
    (tab === 'settings' && !may('templates'))
  )
    tab = 'vid';
  if (activeTab === 'settings' && tab !== 'settings' && !discardAdminDraft())
    return;
  activeTab = tab;
  $('lookup').closest('label').hidden = tab === 'users';
  $('results').hidden = tab === 'users';
  for (const id of ['soc', 'vid', 'ani', 'users', 'settings', 'stats', 'trash'])
    $(id).hidden = id !== tab;
  $('activityCalendar').hidden = !['soc', 'vid', 'ani'].includes(tab);
  if (!$('activityCalendar').hidden) calendar();
  for (const b of document.querySelectorAll('[data-tab]'))
    b.setAttribute('aria-current', String(b.dataset.tab === tab));
  $('pending').hidden =
    pending.size === 0 || !['soc', 'vid', 'ani', 'users'].includes(tab);
  if (tab === 'settings' && !admin()) adminSection = 'animations';
  if (tab === 'users') userList();
  if (tab === 'settings')
    configList($('editPost').value || Object.keys(state.settings.stations)[0]);
  if (tab === 'trash') renderTrash();
  if (tab === 'stats') loadStats();
  notice('');
}
// Organiser la navigation et relier les commandes aux vues métier.
function setupWorkspace() {
  const main = document.querySelector('main'),
    nav = document.querySelector('nav');
  const activityCalendar = document.createElement('section');
  activityCalendar.id = 'activityCalendar';
  activityCalendar.setAttribute('aria-label', 'Calendrier des activités');
  activityCalendar.append($('ani').querySelector('.bar'), $('calendar'));
  $('soc').before(activityCalendar);
  const aside = document.createElement('aside');
  aside.id = 'sidebar';
  aside.setAttribute('aria-label', 'Menu du guichet');
  aside.innerHTML = '<div class="brand"><span class="libraryMark" aria-hidden="true"></span>Ludion</div>';
  main.prepend(aside);
  aside.append(nav);
  const buttons = [...nav.querySelectorAll('button')];
  nav.replaceChildren(buttons[1], buttons[0], buttons[2]);
  for (const [id, tab, label] of [
    ['openUsers', 'users', 'Usagers'],
    ['openAdmin', 'settings', 'Administration'],
    ['openTrash', 'trash', 'Corbeille'],
  ]) {
    const b = $(id);
    b.dataset.tab = tab;
    b.textContent = label;
    nav.append(b);
  }
  const stats = document.createElement('section');
  stats.id = 'stats';
  stats.hidden = true;
  stats.innerHTML =
    '<h2>Statistiques</h2><p>Effectifs déclarés et inscriptions. Les réservations ne constituent pas une présence vérifiée.</p><form id="statsFilter"><div class="fields">' +
    field('Du', 'from', plusDays(day(), -30), 'date', 'required') +
    field('Au', 'to', day(), 'date', 'required') +
    select('Regroupement', 'period', ['jour', 'semaine', 'mois'], 'jour') +
    '</div><div class="fields">' +
    [
      'activite',
      'secteur',
      'poste',
      'jeu',
      'boite',
      'salle',
      'type',
      'categorie',
    ]
      .map((k, i) =>
        select(
          [
            'Activité',
            'Secteur',
            'Poste JV',
            'Jeu vidéo',
            'Boîte',
            'Salle',
            'Type d’animation',
            'Catégorie',
          ][i],
          k,
          [''],
          '',
        ),
      )
      .join('') +
    '</div><button>Actualiser</button><button type="button" id="exportStats">Extraire les statistiques (CSV)</button></form><p id="statsMsg" role="status"></p><div id="statsSummary"></div><div id="statsTable" class="tableWrap"></div>';
  main.append(stats);
  const sb = document.createElement('button');
  sb.id = 'openStats';
  sb.dataset.tab = 'stats';
  sb.textContent = 'Statistiques';
  nav.insertBefore(sb, $('openAdmin'));
  const tools = document.createElement('div');
  tools.className = 'sidebarTools';
  tools.append($('undo'));
  const theme = document.createElement('button');
  theme.id = 'theme';
  theme.type = 'button';
  theme.textContent = 'Mode sombre';
  tools.append(theme);
  aside.append(tools);
  $('undo').title =
    'Annuler la dernière opération (Ctrl+Z, hors champ de saisie)';
  const setTheme = (value) => {
    document.documentElement.dataset.theme = value;
    for (const control of themeControls) {
      control.textContent = value === 'dark' ? 'Mode clair' : 'Mode sombre';
      control.setAttribute('aria-pressed', String(value === 'dark'));
    }
  };
  const themeControls = [theme, $('entryTheme')].filter(Boolean);
  try {
    setTheme(
      localStorage.getItem('guichet-theme') ||
        (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
    );
  } catch {
    setTheme('light');
  }
  for (const control of themeControls) control.onclick = () => {
    const value =
      document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(value);
    try {
      localStorage.setItem('guichet-theme', value);
    } catch {}
  };
  document.addEventListener('keydown', (e) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      e.key.toLowerCase() === 'z' &&
      !e.target.closest('input,textarea,select,[contenteditable="true"]')
    ) {
      e.preventDefault();
      if (!$('undo').disabled) $('undo').click();
    }
  });
  for (const b of nav.querySelectorAll('[data-tab]'))
    b.onclick = () => activateTab(b.dataset.tab);
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.innerHTML =
    '<button id="videoToday">Jour sélectionné</button><button id="videoAll">Toutes les réservations</button>';
  $('videos').before(bar);
  const planning = document.createElement('div');
  planning.id = 'videoPlanning';
  planning.className = 'tableWrap';
  bar.after(planning);
  $('videoToday').onclick = () => {
    tableFilters.videoToday = true;
    renderVideoPlanning();
  };
  $('videoAll').onclick = () => {
    tableFilters.videoToday = false;
    renderVideoPlanning();
  };
  tableFilters.videoToday = true;
  const total = $('totals');
  total.previousElementSibling.remove();
  total.hidden = true;
  setupAdministration();
  $('exportStats').onclick = exportStats;
  $('statsFilter').onsubmit = (e) => {
    e.preventDefault();
    loadStats();
  };
  for (const select of $('statsFilter').querySelectorAll('select'))
    select.onchange = renderStats;
  $('replaceCard').onclick = () => {
    const f = $('personForm').elements,
      source = f.card.value,
      revision = +$('personForm').dataset.revision;
    modal(
      'Remplacement d’une carte perdue',
      `<form id="replacement"><p>${esc(cardLabel(source))}. Vérifier l’identité avant de changer le numéro. Les inscriptions et la limite quotidienne suivent la même fiche.</p>${field('Nouveau numéro de carte', 'target', '', 'text', cardPattern)}<p id="replaceMsg" role="status"></p><button>Remplacer la carte</button></form>`,
    );
    $('replacement').onsubmit = (e) => {
      e.preventDefault();
      const target = e.target.elements.target.value.trim();
      if (
        !confirm(
          'Remplacer ' +
            source +
            ' par ' +
            target +
            ' pour ' +
            nameOf(source) +
            ' ?',
        )
      )
        return;
      submit(
        e.target,
        'replaceMsg',
        'user.replace',
        { source, target, revision },
        async () => {
          $('modal').close();
          await openPerson(target);
          notice('Numéro de carte remplacé.');
        },
      );
    };
  };
  activateTab('vid');
}
// Construire le planning du jour à partir des postes et réservations confirmées.
function renderVideoPlanning() {
  const today = tableFilters.videoToday !== false;
  $('videos').hidden = today;
  $('videoPlanning').hidden = !today;
  $('videoListTools').hidden = today;
  $('videoToday').setAttribute('aria-pressed', String(today));
  $('videoAll').setAttribute('aria-pressed', String(!today));
  const container = $('videoPlanning');
  container.replaceChildren();
  if (!today) return;
  const date = selectedDate || day();
  const posts = Object.keys(state.settings.stations),
    ranges = [
      ...new Set(posts.flatMap((p) => station(p, date)?.slots || [])),
    ].sort();
  const t = document.createElement('table');
  t.className = 'planningGrid';
  const caption = document.createElement('caption');
  caption.textContent = 'Planning JV du ' + labelDate(date);
  t.append(caption);
  const head = document.createElement('thead'),
    hr = document.createElement('tr');
  for (const label of ['Horaire', ...posts]) {
    const th = document.createElement('th');
    th.textContent = label === 'Horaire' ? label : stationLabel(label);
    hr.append(th);
  }
  head.append(hr);
  t.append(head);
  const body = document.createElement('tbody');
  t.append(body);
  for (const range of ranges) {
    const tr = document.createElement('tr');
    if (date === day() && range.slice(0, 5) <= nowTime() && range.slice(-5) > nowTime())
      tr.className = 'currentSlot';
    const time = document.createElement('th');
    time.scope = 'row';
    time.textContent = range;
    tr.append(time);
    for (const post of posts) {
      const td = document.createElement('td'),
        cfg = station(post, date);
      if (!cfg.slots.includes(range)) {
        td.textContent = 'Hors grille';
        td.className = 'unavailable';
        tr.append(td);
        continue;
      }
      const list = state.videos.filter(
          (x) =>
            x.date === date && x.post === post && x.slot === range.slice(0, 5),
        ),
        closed =
          cfg.enabled === false || state.settings.closedDates?.includes(date);
      const hasGames = cfg.games.length > 0;
      const title = document.createElement('strong');
      title.textContent =
        list[0]?.game || (closed ? 'Poste fermé' : hasGames ? 'Jeu à choisir' : 'Catalogue vide');
      td.append(title);
      for (const x of list) {
        const line = document.createElement('div');
        line.className = 'planningBooking';
        const name = document.createElement(may('edit') ? 'button' : 'span');
        name.textContent = cardLabel(x.card);
        if (may('edit')) {
          name.title = 'Déplacer cette inscription';
          name.onclick = () => editVideo(x);
        }
        line.append(name);
        if (may('cancel')) {
          const cancel = document.createElement('button');
          cancel.textContent = 'Retirer';
          cancel.className = 'cancelBooking';
          cancel.setAttribute(
            'aria-label',
            'Retirer ' + cardLabel(x.card) + ' · ' + post + ' · ' + range,
          );
          cancel.onclick = () => remove('video', [x]);
          line.append(cancel);
        }
        td.append(line);
      }
      const space = document.createElement('small');
      space.textContent = closed
        ? 'Fermé'
        : hasGames ? Math.max(0, cfg.capacity - list.length) + ' place(s) libre(s)' : '';
      td.append(space);
      if (!closed && hasGames && date >= day() && list.length < cfg.capacity) {
        const booking = document.createElement('button');
        booking.textContent = 'Inscrire';
        booking.setAttribute('aria-label', 'Inscrire · ' + post + ' · ' + range);
        booking.onclick = () => videoForm([], { date, post, slot: range.slice(0, 5) });
        td.append(booking);
      }
      tr.append(td);
    }
    body.append(tr);
  }
  if (ranges.length) container.append(t);
  else container.textContent = 'Aucun créneau le ' + labelDate(date) + '.';
}
async function loadStats() {
  if (!admin()) return;
  const f = $('statsFilter').elements;
  try {
    statsRows = await api.stats(f.from.value, f.to.value);
    for (const key of [
      'activite',
      'secteur',
      'poste',
      'jeu',
      'boite',
      'salle',
      'type',
      'categorie',
    ]) {
      const before = f[key].value;
      f[key].innerHTML = opts(
        [
          '',
          ...new Set(statsRows.map((x) => x.dimensions[key]).filter(Boolean)),
        ],
        before,
      );
    }
    renderStats();
    $('statsMsg').textContent = 'Statistiques actualisées.';
    return true;
  } catch (error) {
    $('statsMsg').textContent = error.message;
  }
}
function statsDisplay() {
  const f = $('statsFilter').elements,
    groups = new Map();
  for (const row of statsRows) {
    if (
      [
        'activite',
        'secteur',
        'poste',
        'jeu',
        'boite',
        'salle',
        'type',
        'categorie',
      ].some((k) => f[k].value && row.dimensions[k] !== f[k].value)
    )
      continue;
    let period = row.jour;
    if (f.period.value === 'mois') period = period.slice(0, 7);
    if (f.period.value === 'semaine') {
      const date = new Date(period + 'T12:00:00');
      date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
      period = iso(date);
    }
    const dims = row.dimensions,
      key = JSON.stringify([period, dims]),
      sum = groups.get(key) || {
        periode: period,
        ...dims,
        passages: 0,
        personnes: 0,
        enfants: 0,
        adultes: 0,
        accompagnateurs: 0,
      };
    for (const k of [
      'passages',
      'personnes',
      'enfants',
      'adultes',
      'accompagnateurs',
    ])
      sum[k] += row[k];
    groups.set(key, sum);
  }
  return [...groups.values()].sort(
    (a, b) =>
      a.periode.localeCompare(b.periode) ||
      a.activite.localeCompare(b.activite),
  );
}
function renderStats() {
  const list = statsDisplay();
  $('statsSummary').textContent =
    list.reduce((n, x) => n + x.passages, 0) +
    ' saisie(s), ' +
    list.reduce((n, x) => n + x.personnes, 0) +
    ' personnes déclarées. Enfants/adultes détaillés seulement lorsque ces champs existent.';
  const t = document.createElement('table'),
    cols = [
      'periode',
      'activite',
      'secteur',
      'poste',
      'jeu',
      'boite',
      'salle',
      'type',
      'heure',
      'categorie',
      'passages',
      'personnes',
      'enfants',
      'adultes',
      'accompagnateurs',
    ];
  const head = document.createElement('thead'),
    hr = document.createElement('tr');
  for (const c of cols) {
    const th = document.createElement('th');
    th.textContent = c;
    hr.append(th);
  }
  head.append(hr);
  t.append(head);
  const body = document.createElement('tbody');
  for (const x of list) {
    const tr = document.createElement('tr');
    for (const c of cols) {
      const td = document.createElement('td');
      td.textContent = x[c] ?? '';
      tr.append(td);
    }
    body.append(tr);
  }
  t.append(body);
  $('statsTable').replaceChildren(t);
  scrollableByKeyboard($('statsTable'), true);
}
// Un tableau large sans bouton doit pouvoir défiler au clavier (WCAG 2.1.1).
function scrollableByKeyboard(wrap, on) {
  if (on) {
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', 'Tableau des statistiques');
  } else {
    wrap.removeAttribute('tabindex');
    wrap.removeAttribute('role');
    wrap.removeAttribute('aria-label');
  }
}
let adminSection = 'postes';
const adminLabels = {
  postes: 'Postes JV',
  animations: 'Animations',
  societe: 'Jeux de société',
  acces: 'Accès des agents',
};
// Demander confirmation avant d’abandonner des réglages non enregistrés.
function discardAdminDraft() {
  const form = $('config');
  if (form.dataset.saving) return false;
  if (
    form.dataset.dirty &&
    !confirm(
      'Des modifications ne sont pas enregistrées dans cette rubrique. Les abandonner ?',
    )
  )
    return false;
  delete form.dataset.dirty;
  return true;
}
function applyAdminPanel() {
  if (!admin() && may('templates')) adminSection = 'animations';
  for (const panel of document.querySelectorAll('[data-admin-panel]')) {
    const active =
      panel.dataset.adminPanel === adminSection &&
      (admin() || may('templates'));
    panel.hidden = !active;
    for (const input of panel.querySelectorAll('input,select,textarea,button'))
      input.disabled =
        !!$('config').dataset.saving ||
        !active ||
        input.closest('label')?.hidden ||
        (input.name === 'weekday' && !$('config').dataset.postKey);
  }
  for (const button of document.querySelectorAll('[data-admin-tab]')) {
    const active = button.dataset.adminTab === adminSection;
    button.hidden = !admin() && button.dataset.adminTab !== 'animations';
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  }
  for (const group of $('admin-animations').children)
    if (group.id !== 'templateManager')
      group.hidden = !admin() || group.querySelector('[name=count]') !== null;
  $('adminSave').closest('.actions').hidden = !admin();
  $('adminSave').textContent = 'Enregistrer : ' + adminLabels[adminSection];
}
function readBoxList(selected = '') {
  $('editBox').innerHTML =
    '<option value="">Nouvelle boîte</option>' +
    Object.entries(state.settings.boxes || {})
      .sort(([a], [b]) => a.localeCompare(b, 'fr', { numeric: true }))
      .map(
        ([code, box]) =>
          `<option value="${esc(code)}" ${selected === code ? 'selected' : ''}>${esc(code + ' · ' + box.title)}</option>`,
      )
      .join('');
}
function loadBox(code) {
  const f = $('config').elements,
    box = state.settings.boxes?.[code];
  f.boxCode.value = code;
  f.boxTitle.value = box?.title || '';
  f.boxSector.value = box?.sector || 'Jeunesse';
  delete $('config').dataset.dirty;
}
function openAgentDevices() {
  modal('Postes agents', `
    <p>Une fois activé, ce navigateur peut ouvrir le guichet en mode Agent en un clic.</p>
    <form id="agentDeviceForm">
      ${field('Nom de ce poste', 'label', '', 'text', 'required maxlength="80"')}
      <button type="submit" class="primary">Activer ce navigateur</button>
    </form>
    <p id="agentDeviceStatus" role="status"></p><div id="agentDeviceList"></div>
  `);
  const form = $('agentDeviceForm'),
    message = $('agentDeviceStatus'),
    list = $('agentDeviceList');
  async function load(devices = null) {
    const rows = devices ?? await api.devices();
    const current = api.activeDevice();
    form.hidden = rows.some((device) => device.compte === current);
    list.replaceChildren();
    if (!rows.length) list.textContent = 'Aucun poste activé.';
    for (const device of rows) {
      const row = document.createElement('div');
      row.className = 'row';
      const label = document.createElement('span');
      label.textContent = device.libelle + (device.compte === current ? ' · Ce navigateur' : '');
      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.textContent = 'Révoquer';
      revoke.setAttribute('aria-label', 'Révoquer ' + device.libelle);
      revoke.onclick = async () => {
        if (!confirm('Révoquer l’accès du poste « ' + device.libelle + ' » ?')) return;
        revoke.disabled = true;
        try {
          await load(await api.devices('revoquer', device.compte));
          message.textContent = 'Poste révoqué.';
        } catch (error) {
          message.textContent = error.message;
        } finally {
          revoke.disabled = false;
        }
      };
      row.append(label, revoke);
      list.append(row);
    }
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    message.textContent = 'Activation en cours…';
    try {
      await api.activateDevice(form.elements.label.value.trim());
      await load();
      message.textContent = 'Ce navigateur est activé.';
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  load().catch((error) => { message.textContent = error.message; });
}
const adminEditors = [];
function adminCollection(input, type, singular) {
  const wrapper = input.closest('label');
  const editor = document.createElement('fieldset');
  editor.className = 'collectionEditor';
  editor.dataset.collection = input.name;
  const legend = document.createElement('legend');
  legend.textContent = wrapper.firstChild.textContent.trim().replace(/ \(.*\)$/, '');
  const list = document.createElement('div');
  const add = document.createElement('button');
  add.type = 'button';
  add.textContent = 'Ajouter ' + singular;
  const sync = () => {
    const rows = [...list.children].map((row) => [...row.querySelectorAll('input')]);
    if (type !== 'range') {
      input.value = rows.map(([field]) => field.value).join('\n');
      return;
    }
    rows.sort(([a], [b]) => a.value.localeCompare(b.value));
    let previousEnd = '';
    input.value = rows.map(([start, end]) => {
      let error = '';
      if (start.value && end.value) {
        if (start.value >= end.value) error = 'La fin doit suivre le début.';
        else if (start.value < previousEnd) error = 'Ce créneau chevauche le précédent.';
        if (end.value > previousEnd) previousEnd = end.value;
      }
      end.setCustomValidity(error);
      return start.value + '–' + end.value;
    }).join('\n');
  };
  const append = (value = '') => {
    const row = document.createElement('div');
    row.className = 'collectionRow';
    const [start, end] = value.split('–');
    row.innerHTML = (type === 'range'
      ? field('Début', '', start, 'time', 'required') + field('Fin', '', end, 'time', 'required')
      : field(type === 'date' ? 'Date' : 'Intitulé', '', value, type, 'required maxlength="100"')) +
      '<button type="button" aria-label="Retirer ' + singular + '">Retirer</button>';
    list.append(row);
    row.querySelector('button').onclick = () => {
      row.remove();
      sync();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      add.focus();
    };
    return row;
  };
  list.oninput = sync;
  add.onclick = () => {
    append().querySelector('input').focus();
    sync();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  input.required = false;
  wrapper.hidden = true;
  editor.append(legend, list, add);
  wrapper.after(editor);
  adminEditors.push(() => {
    list.replaceChildren();
    for (const value of lines(input.value)) append(value);
    sync();
  });
}
function refreshAdminEditors() {
  for (const refresh of adminEditors) refresh();
  const editor = $('dateExceptionFields');
  if (editor) {
    const date = $('config').elements.exceptionDate.value;
    editor.hidden = !date;
    const current = station($('editPost').value, date);
    $('dateExceptionSummary').textContent = current && current.enabled !== false &&
      !state.settings.closedDates?.includes(date)
      ? current.slots.join(' · ') || 'Aucun créneau'
      : 'Fermé';
  }
  renderAdminWeek();
}
let adminWeek;
const mondayOf = (date) => plusDays(date, -((new Date(date + 'T12:00:00').getDay() + 6) % 7));
function renderAdminWeek() {
  const grid = $('adminWeek');
  if (!grid) return;
  const f = $('config').elements;
  const monday = adminWeek || mondayOf(day());
  grid.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const date = plusDays(monday, i);
    const config = station($('editPost').value, date);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'day';
    button.setAttribute('aria-pressed', String(date === f.exceptionDate.value));
    button.textContent = new Date(date + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    const summary = document.createElement('small');
    summary.textContent = !config || config.enabled === false || state.settings.closedDates?.includes(date)
      ? 'Fermé' : config.slots.length + ' créneau(x)';
    button.append(summary);
    button.onclick = () => {
      f.exceptionDate.value = date;
      f.exceptionDate.onchange();
      [...grid.children][i]?.focus();
    };
    grid.append(button);
  }
}
// Séparer les rubriques d’administration et leurs enregistrements.
function setupAdministration() {
  const form = $('config'),
    f = form.elements,
    settings = $('settings'),
    actions = form.querySelector('.actions'),
    msg = $('configMsg');
  const tabs = document.createElement('div');
  tabs.id = 'adminTabs';
  tabs.className = 'adminTabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Rubriques d’administration');
  const intro = document.createElement('p');
  intro.className = 'muted';
  intro.textContent =
    'Choisir une rubrique. Le bouton d’enregistrement applique uniquement ses réglages.';
  settings.querySelector('h2').after(intro, tabs);
  const panels = {};
  for (const [key, label] of Object.entries(adminLabels)) {
    const panel = document.createElement('div');
    panel.dataset.adminPanel = key;
    panel.id = 'admin-' + key;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', 'admin-tab-' + key);
    panels[key] = panel;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'admin-tab-' + key;
    button.dataset.adminTab = key;
    button.textContent = label;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', panel.id);
    tabs.append(button);
    button.onclick = () => {
      if (!admin() && key !== 'animations') return;
      if (key === adminSection) return;
      if (!discardAdminDraft()) return;
      readConfig();
      adminSection = key;
      applyAdminPanel();
    };
    button.onkeydown = (e) => {
      const list = [...tabs.children].filter((x) => !x.hidden),
        index = list.indexOf(button);
      let target;
      if (e.key === 'ArrowRight') target = list[(index + 1) % list.length];
      if (e.key === 'ArrowLeft')
        target = list[(index + list.length - 1) % list.length];
      if (e.key === 'Home') target = list[0];
      if (e.key === 'End') target = list[list.length - 1];
      if (target) {
        e.preventDefault();
        target.click();
        if (target.getAttribute('aria-selected') === 'true') target.focus();
      }
    };
  }
  const group = (panel, title, names, help) => {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'adminGroup';
    const legend = document.createElement('legend');
    legend.textContent = title;
    fieldset.append(legend);
    if (help) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = help;
      fieldset.append(p);
    }
    const fields = document.createElement('div');
    fields.className = 'adminFields';
    for (const name of names)
      fields.append(
        (name === 'editPost' ? $('editPost') : f[name]).closest('label'),
      );
    fieldset.append(fields);
    panel.append(fieldset);
    return fieldset;
  };
  group(
    panels.postes,
    'Poste à gérer',
    ['editPost'],
    'Sélectionner un poste existant pour le modifier ou créer un nouveau poste.',
  );
  const newPost = document.createElement('button');
  newPost.type = 'button';
  newPost.id = 'newPost';
  newPost.textContent = 'Ajouter un poste';
  panels.postes.firstElementChild.append(newPost);
  group(
    panels.postes,
    'Identification de la console',
    ['postName', 'postAlias'],
    'Le nom peut être modifié. Les réservations et les réglages propres au poste suivent son nouveau nom.',
  );
  const schedule = group(
    panels.postes,
    'Disponibilités et créneaux',
    ['weekday', 'enabled', 'capacity', 'slots'],
    'Modifier la grille habituelle, un jour récurrent ou une date dans le calendrier du poste.',
  );
  const exceptions = group(
    panels.postes,
    'Exception à une date',
    ['exceptionDate', 'exceptionClosed', 'exceptionSlots', 'exceptionGames'],
    'Une modification à cette date prime sur la grille récurrente. Des créneaux et jeux vides reprennent la grille habituelle du jour.',
  );
  const details = document.createElement('details');
  details.id = 'adminExceptions';
  details.open = true;
  const summary = document.createElement('summary');
  summary.textContent = 'Réglages à une date précise';
  details.append(summary, exceptions);
  schedule.append(details);
  exceptions.insertAdjacentHTML('afterbegin',
    '<div class="actions"><button type="button" id="adminWeekPrev">Semaine précédente</button><button type="button" id="adminWeekNext">Semaine suivante</button></div><div id="adminWeek" class="week" aria-label="Disponibilités de la console"></div>');
  exceptions.insertAdjacentHTML('beforeend', '<button id="removeDateException" type="button" hidden>Revenir aux horaires habituels</button>');
  const exceptionFields = document.createElement('div');
  exceptionFields.id = 'dateExceptionFields';
  exceptionFields.className = 'adminFields';
  exceptionFields.hidden = true;
  exceptionFields.innerHTML = '<p id="dateExceptionSummary" aria-live="polite"></p>';
  for (const name of ['exceptionClosed', 'exceptionSlots', 'exceptionGames'])
    exceptionFields.append(exceptions.querySelector('[name=' + name + ']').closest('label'));
  exceptionFields.append(exceptions.querySelector('#removeDateException'));
  exceptions.append(exceptionFields);
  exceptions.querySelector('#removeDateException').onclick = () => {
    form.dataset.exceptionDirty = '1';
    form.dataset.exceptionRemove = '1';
    form.dataset.dirty = '1';
    $('configMsg').textContent = 'Enregistrer pour rétablir les horaires habituels à cette date.';
  };
  for (const [id, step] of [['adminWeekPrev', -7], ['adminWeekNext', 7]]) {
    exceptions.querySelector('#' + id).onclick = () => {
      const base = adminWeek || mondayOf(day());
      adminWeek = plusDays(base, step);
      renderAdminWeek();
    };
  }
  group(
    schedule,
    'Fermetures de toutes les consoles',
    ['closedDates'],
    'Une fermeture avec des réservations nécessite une confirmation.',
  );
  group(panels.postes, 'Jeux', ['games'], 'Liste des jeux pour la grille sélectionnée.');
  group(panels.postes, 'Consigne', ['instruction']);
  group(
    panels.animations,
    'Types d’animation',
    ['eventTypes'],
    'Utilisés pour classer les séances et filtrer les statistiques.',
  );
  const rules = document.createElement('p');
  rules.className = 'adminHelp';
  rules.textContent =
    'Une carte et un âge sont requis par participant inscrit. Une confirmation est demandée aux agents au-delà de J+15.';
  panels.animations.append(rules);
  const models = document.createElement('fieldset');
  models.id = 'templateManager';
  models.className = 'adminGroup';
  models.innerHTML =
    '<legend>Modèles d’animations</legend><p>Un modèle prépare les paramètres d’une nouvelle séance. Le modifier ou le supprimer ne change pas les séances déjà créées.</p><button type="button" id="newTemplate">Créer un modèle</button><div id="templateList"></div>';
  panels.animations.append(models);
  models.querySelector('#newTemplate').onclick = () => editTemplate();
  const boxSelect = document.createElement('label');
  boxSelect.textContent = 'Boîte à gérer';
  const boxChoice = document.createElement('select');
  boxChoice.id = 'editBox';
  boxSelect.append(boxChoice);
  panels.societe.append(boxSelect);
  group(
    panels.societe,
    'Catalogue des boîtes',
    ['boxCode', 'boxTitle', 'boxSector'],
    'Choisir une boîte pour la corriger. Pour en ajouter une, choisir Nouvelle boîte et renseigner son numéro, son titre et son secteur.',
  );
  group(
    panels.acces,
    'Actions autorisées aux agents',
    [
      'manageEvents',
      'permission-edit',
      'permission-cancel',
      'permission-templates',
    ],
    'Ces autorisations s’appliquent à toutes les sessions Agent. La gestion des modèles est indépendante de celle des séances. Les statistiques, autres paramètres et suppressions de fiches restent réservés à l’administration.',
  );
  if (!api.demo) {
    const devices = document.createElement('button');
    devices.type = 'button';
    devices.textContent = 'Gérer les postes agents';
    devices.onclick = openAgentDevices;
    panels.acces.prepend(devices);
  }
  actions.classList.add('adminActions');
  actions.querySelector('button').id = 'adminSave';
  msg.className = 'adminFeedback';
  actions.append(msg);
  form.replaceChildren(...Object.values(panels), actions);
  for (const [name, type, singular] of [
    ['slots', 'range', 'un créneau'],
    ['exceptionSlots', 'range', 'un créneau exceptionnel'],
    ['games', 'text', 'un jeu'],
    ['exceptionGames', 'text', 'un jeu exceptionnel'],
    ['closedDates', 'date', 'une fermeture'],
    ['eventTypes', 'text', 'un type'],
  ]) adminCollection(f[name], type, singular);
  // Les éléments ont été déplacés : retirer les anciens textes d’introduction.
  for (const child of [...settings.children])
    if (
      ![settings.querySelector('h2'), intro, tabs, form, $('totals')].includes(
        child,
      )
    )
      child.remove();
  form.addEventListener('input', (e) => {
    if (['editPost', 'editBox'].includes(e.target.id) || ['weekday', 'exceptionDate'].includes(e.target.name)) return;
    if (e.target.closest('#adminExceptions')) {
      form.dataset.exceptionDirty = '1';
      delete form.dataset.exceptionRemove;
    }
    if (['enabled', 'capacity', 'slots', 'games', 'instruction'].includes(e.target.name) ||
        e.target.closest('[data-collection="slots"], [data-collection="games"]'))
      form.dataset.gridDirty = '1';
    form.dataset.dirty = '1';
    $('configMsg').textContent = 'Modifications non enregistrées.';
  });
  form.addEventListener('change', (e) => {
    if (e.target.id !== 'editPost' && e.target.id !== 'editBox' && !['weekday', 'exceptionDate'].includes(e.target.name))
      form.dataset.dirty = '1';
  });
  $('editPost').onchange = () => {
    const selected = $('editPost').value;
    if (!discardAdminDraft()) {
      $('editPost').value = form.dataset.postKey || '';
      return;
    }
    readConfig();
  };
  newPost.onclick = () => {
    if (!discardAdminDraft()) return;
    $('editPost').value = '';
    readConfig();
    f.postName.focus();
  };
  boxChoice.onchange = () => {
    const code = boxChoice.value;
    if (!discardAdminDraft()) {
      boxChoice.value = f.boxCode.value;
      return;
    }
    loadBox(code);
  };
  f.boxCode.onchange = () => {
    const box = state.settings.boxes?.[f.boxCode.value.trim()];
    if (box) {
      f.boxTitle.value = box.title;
      f.boxSector.value = box.sector;
    }
  };
  applyAdminPanel();
}

const eventTemplateKeys = [
  'title',
  'time',
  'endTime',
  'room',
  'info',
  'referent',
  'audience',
  'minAge',
  'maxAge',
  'mode',
  'cap',
  'count',
  'announcement',
  'image',
  'eventType',
];
function renderTemplates() {
  const list = $('templateList');
  if (!list) return;
  const signature = JSON.stringify([
    !!may('templates'),
    state.settings.eventTemplates,
  ]);
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.replaceChildren();
  if (!may('templates')) return;
  for (const [name, model] of Object.entries(
    state.settings.eventTemplates || {},
  ).sort(([a], [b]) => a.localeCompare(b, 'fr'))) {
    const row = document.createElement('div');
    row.className = 'templateActions';
    const label = document.createElement('span');
    label.textContent = name + ' · ' + model.title;
    row.append(label);
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Modifier';
    edit.setAttribute('aria-label', 'Modifier le modèle ' + name);
    edit.onclick = () => editTemplate(name);
    row.append(edit);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Supprimer';
    remove.setAttribute('aria-label', 'Supprimer le modèle ' + name);
    remove.onclick = async () => {
      if (
        confirm(
          'Supprimer le modèle « ' +
            name +
            ' » ? Les séances existantes seront conservées.',
        )
      )
        await command(
          'template.remove',
          { name, revision: state.settingsRevision },
          'Modèle supprimé.',
        );
    };
    row.append(remove);
    list.append(row);
  }
  if (!list.children.length)
    list.textContent =
      'Aucun modèle. Créer un premier modèle pour préparer les prochaines séances.';
}
function editTemplate(name = '') {
  if (!may('templates')) return;
  const m = state.settings.eventTemplates?.[name] || {},
    revision = state.settingsRevision;
  modal(
    name ? 'Modifier un modèle' : 'Créer un modèle',
    `<form id="templateForm"><p>Ces paramètres seront proposés pour une nouvelle séance ; aucune séance n’est créée ici.</p><div class="fields">
 ${field('Nom du modèle', 'name', name, 'text', 'required maxlength="100"')}${field('Titre de la séance', 'title', m.title || '', 'text', 'required maxlength="200"')}${select('Type d’animation (facultatif)', 'eventType', ['', ...(state.settings.eventTypes || []), ...(m.eventType && !(state.settings.eventTypes || []).includes(m.eventType) ? [m.eventType] : [])], m.eventType || '')}
 ${field('Heure de début', 'time', m.time || '14:00', 'time', 'required')}${field('Heure de fin', 'endTime', m.endTime || '15:00', 'time', 'required')}${select('Salle (facultative)', 'room', ['', 'Créazone', 'Salle JV'], m.room || '')}
 ${field('Renseignements', 'info', m.info || '')}${field('Intervenant ou référent', 'referent', m.referent || '')}${field('Public', 'audience', m.audience || '')}${field('Âge minimum (ans)', 'minAge', m.minAge ?? '', 'number', 'min="0" step="0.1"')}${field('Âge maximum (ans)', 'maxAge', m.maxAge ?? '', 'number', 'min="0" step="0.1"')}${select('Mode', 'mode', ['inscription', 'libre'], m.mode || 'inscription')}${field('Nombre maximal de participants (facultatif)', 'cap', m.cap ?? '', 'number', 'min="1"')}</div><label>Texte d’annonce<textarea name="announcement" rows="3">${esc(m.announcement || '')}</textarea></label>${field('Lien vers un visuel facultatif', 'image', m.image || '', 'url')}<p id="templateMsg" role="status"></p><button class="primary">Enregistrer le modèle</button></form>`,
  );
  const form = $('templateForm');
  form.onsubmit = (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    for (const k of ['cap', 'minAge', 'maxAge'])
      values[k] = values[k] === '' ? null : +values[k];
    values.count = true;
    submit(
      form,
      'templateMsg',
      'template.save',
      {
        name: values.name.trim(),
        oldName: name,
        model: Object.fromEntries(
          eventTemplateKeys.map((k) => [k, values[k] ?? null]),
        ),
        revision,
      },
      () => {
        $('modal').close();
        notice('Modèle enregistré.');
        renderTemplates();
      },
    );
  };
}
// Exporter les agrégats filtrés, sans identité ni numéro de carte.
async function exportStats() {
  if (!admin() || !$('statsFilter').reportValidity() || !(await loadStats()))
    return;
  const cols = [
    'periode',
    'activite',
    'secteur',
    'poste',
    'jeu',
    'boite',
    'salle',
    'type',
    'heure',
    'categorie',
    'passages',
    'personnes',
    'enfants',
    'adultes',
    'accompagnateurs',
  ];
  const quote = (value) => {
    let v = String(value ?? '');
    if (/^[\s]*[=+@-]/.test(v)) v = "'" + v;
    return '"' + v.replace(/"/g, '""') + '"';
  };
  const csv =
    '\ufeff' +
    [cols, ...statsDisplay().map((x) => cols.map((k) => x[k] ?? ''))]
      .map((row) => row.map(quote).join(';'))
      .join('\r\n');
  const url = URL.createObjectURL(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
    ),
    a = document.createElement('a');
  a.href = url;
  a.download =
    'statistiques-' +
    $('statsFilter').elements.from.value +
    '-' +
    $('statsFilter').elements.to.value +
    '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('statsMsg').textContent =
    'Extraction CSV des statistiques affichées téléchargée.';
}
function updateTemplateChoices(form, selected = '') {
  const input = form.elements.template;
  if (!input) return;
  input.innerHTML =
    '<option value="">Sans modèle</option>' +
    opts(
      Object.keys(state.settings.eventTemplates || {}).sort((a, b) =>
        a.localeCompare(b, 'fr'),
      ),
      selected,
    );
}
function updateBulkTools() {
  for (const [id, kind, list] of [
    ['bulkVideo', 'video', state.videos],
    ['bulkBoard', 'board', state.boards],
  ])
    if ($(id))
      $(id).disabled = !list.some((x) => selectedRows[kind]?.has(x.id));
}

setupWorkspace();
api.enableLogin();
