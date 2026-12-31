const express = require('express');
const http = require('http');
const { Server } = require("socket.io");
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const fetch = require('node-fetch');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e7, pingInterval: 20000, pingTimeout: 30000 });

const DATA_DIR = path.join(__dirname, 'data'), FONTS_DIR = path.join(__dirname, 'fonts'), ROOM_AVA_DIR = path.join(__dirname, 'room_avatars');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);
if (!fs.existsSync(FONTS_DIR)) fs.mkdirSync(FONTS_DIR);
if (!fs.existsSync(ROOM_AVA_DIR)) fs.mkdirSync(ROOM_AVA_DIR);

const read = (f) => {
    try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, f))); } 
    catch(e) { return f === 'users.json' ? [] : {}; }
};
const write = (f, d) => fs.writeFileSync(path.join(DATA_DIR, f), JSON.stringify(d, null, 2));

const init = (f, d) => { if (!fs.existsSync(path.join(DATA_DIR, f))) write(f, d); };
init('users.json', []); init('rooms.json', {}); init('clans.json', {});
init('items.json', []);
init('transactions.json', []);
init('sites.json', {});
init('pages.json', {});
init('zones.json', ['orm', 'omic', 'ogh']);
init('sessions.json', {});
init('reads.json', {});
init('preferences.json', {});
init('translations.json', {});
init('neo_letters.json', {});

let SUPPORTED_LANGUAGES = [];
try {
    SUPPORTED_LANGUAGES = JSON.parse(fs.readFileSync(path.join(__dirname, 'languages.json'), 'utf8'));
} catch (e) {}
if (!Array.isArray(SUPPORTED_LANGUAGES) || !SUPPORTED_LANGUAGES.length) {
    SUPPORTED_LANGUAGES = [{ code: 'ru', name: 'русский' }, { code: 'en', name: 'английский' }];
}
const SUPPORTED_LANGUAGE_CODES = new Set(SUPPORTED_LANGUAGES.map(l => l.code));
let I18N_CATALOG = [];
try { I18N_CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, 'i18n-catalog.json'), 'utf8')); } catch (e) {}
if (!Array.isArray(I18N_CATALOG)) I18N_CATALOG = [];
const readPagesStore = () => {
    const pages = read('pages.json');
    if(pages && !Array.isArray(pages) && typeof pages === 'object' && Object.keys(pages).length) return pages;
    const legacy = read('sites.json');
    if(legacy && !Array.isArray(legacy) && typeof legacy === 'object' && Object.keys(legacy).length) {
        write('pages.json', legacy);
        return legacy;
    }
    return (pages && !Array.isArray(pages) && typeof pages === 'object') ? pages : {};
};

const writePagesStore = (pages) => {
    write('pages.json', pages);
    // Keep compatibility with older builds that still read sites.json
    write('sites.json', pages);
};

const DEFAULT_SITE_ZONES = ['ormolar', 'orm', 'omic', 'ogh'];

const ensureOrmolarInfra = () => {
    const pages = readPagesStore();
    if(!pages || Array.isArray(pages) || typeof pages !== 'object') writePagesStore({});

    let zones = read('zones.json');
    if(!Array.isArray(zones)) zones = [];
    let changed = false;
    DEFAULT_SITE_ZONES.forEach((z) => {
        if(!zones.includes(z)) {
            zones.push(z);
            changed = true;
        }
    });
    if(changed) write('zones.json', zones);
};
ensureOrmolarInfra();

const ADMIN_LOGIN = "Омикрун";
const ADMIN_PASS = "omicroon1326";
const TEAPG_BUS_ROOM_ID = 'room_teapg_handlers';
const TEAPG_BUS_TITLE = 'TEAPG Handler Bus';
const generateToken = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней, срок продлевается при входе

const createSession = (username, isAdmin) => {
    const sessions = read('sessions.json');
    const store = (sessions && typeof sessions === 'object' && !Array.isArray(sessions)) ? sessions : {};
    const now = Date.now();
    for(const key of Object.keys(store)) {
        const item = store[key];
        if(!item || !item.expiresAt || item.expiresAt <= now) delete store[key];
    }
    const token = crypto.randomBytes(32).toString('hex');
    store[token] = { username, isAdmin: !!isAdmin, createdAt: now, expiresAt: now + SESSION_TTL_MS };
    write('sessions.json', store);
    return token;
};

const getSession = (rawToken) => {
    const token = String(rawToken || '').trim();
    if(!/^[a-f0-9]{64}$/.test(token)) return null;
    const sessions = read('sessions.json');
    if(!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) return null;
    const session = sessions[token];
    if(!session || !session.expiresAt || session.expiresAt <= Date.now()) return null;
    return { ...session, token };
};

const revokeSession = (rawToken) => {
    const token = String(rawToken || '').trim();
    if(!token) return;
    const sessions = read('sessions.json');
    if(sessions && typeof sessions === 'object' && !Array.isArray(sessions) && sessions[token]) {
        delete sessions[token];
        write('sessions.json', sessions);
    }
};

// --- Настройки пользователей и перевод интерфейса ---
const readPreferences = () => {
    const prefs = read('preferences.json');
    return (prefs && typeof prefs === 'object' && !Array.isArray(prefs)) ? prefs : {};
};

const getUserLanguage = (username) => {
    const language = readPreferences()[username]?.language;
    return SUPPORTED_LANGUAGE_CODES.has(language) ? language : 'ru';
};

const setUserLanguage = (username, language) => {
    const prefs = readPreferences();
    prefs[username] = { ...(prefs[username] || {}), language };
    write('preferences.json', prefs);
};

// --- Прочитанные и новые сообщения ---
const loadReads = () => {
    const raw = read('reads.json');
    return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
};

const getLastMessageId = (room) => {
    const msgs = Array.isArray(room && room.msgs) ? room.msgs : [];
    const last = msgs[msgs.length - 1];
    const id = Number(last && last.id);
    return Number.isFinite(id) ? id : 0;
};

const getAllUsernames = () => {
    const names = new Set();
    for(const user of read('users.json')) {
        if(user && user.username) names.add(user.username);
    }
    names.add(ADMIN_LOGIN);
    return [...names];
};

const canSeeRoom = (room, username) => {
    if(!room || room.hidden) return false;
    if(room.isDm && !(room.participants || []).includes(username)) return false;
    if(room.isClan && !(room.participants || []).includes(username)) return false;
    return true;
};

const ensureReadBaseline = (username) => {
    const reads = loadReads();
    if(!reads[username] || typeof reads[username] !== 'object' || Array.isArray(reads[username])) reads[username] = {};
    let changed = false;
    for(const room of Object.values(read('rooms.json'))) {
        if(!canSeeRoom(room, username)) continue;
        if(!Object.prototype.hasOwnProperty.call(reads[username], room.id)) {
            reads[username][room.id] = getLastMessageId(room);
            changed = true;
        }
    }
    if(changed) write('reads.json', reads);
};

const ensureRoomBaselines = (room) => {
    const reads = loadReads();
    const baseline = getLastMessageId(room);
    let changed = false;
    for(const username of getAllUsernames()) {
        if(!canSeeRoom(room, username)) continue;
        if(!reads[username] || typeof reads[username] !== 'object' || Array.isArray(reads[username])) reads[username] = {};
        if(!Object.prototype.hasOwnProperty.call(reads[username], room.id)) {
            reads[username][room.id] = baseline;
            changed = true;
        }
    }
    if(changed) write('reads.json', reads);
};

const getUserUnreadCounts = (username) => {
    const reads = loadReads();
    const state = reads[username];
    const counts = {};
    if(!state || typeof state !== 'object') return counts;
    for(const room of Object.values(read('rooms.json'))) {
        if(!canSeeRoom(room, username)) continue;
        if(!Object.prototype.hasOwnProperty.call(state, room.id)) continue;
        const lastRead = Number(state[room.id]) || 0;
        let count = 0;
        for(const message of (Array.isArray(room.msgs) ? room.msgs : [])) {
            if(Number(message.id) > lastRead && message.user !== username) count++;
        }
        if(count > 0) counts[room.id] = count;
    }
    return counts;
};

const emitUnreadCountsToUser = (username) => {
    if(!username) return;
    const counts = getUserUnreadCounts(username);
    for(const client of io.sockets.sockets.values()) {
        if(client.data && client.data.username === username) client.emit('unread_counts', counts);
    }
};

const emitUnreadCountsToAll = () => {
    for(const client of io.sockets.sockets.values()) {
        if(client.data && client.data.username) {
            client.emit('unread_counts', getUserUnreadCounts(client.data.username));
        }
    }
};

// --- Curfew (комендантский час) ---
// В это время ограничиваем исходящий трафик пользователей и крутим "прокси-слоты".
let CURFEW_ENABLED = true;
// Пример: с 00:00 до 06:00 по серверному времени
const CURFEW_START_HOUR = 0;
const CURFEW_END_HOUR = 6;
const CURFEW_BYTES_PER_MINUTE = 4 * 1024 * 1024; // 4 МБ в минуту на пользователя
const CURFEW_PROXY_ROTATION_MS = 60 * 1000; // раз в минуту
const CURFEW_PROXIES = ['proxy-slot-1', 'proxy-slot-2', 'proxy-slot-3'];

// --- Server down (maintenance) ---
let SERVER_DOWN = false;
const SERVER_DOWN_MESSAGE = 'Сервер сейчас недоступен, приносим извинения.';

const isCurfewActive = () => {
    if (!CURFEW_ENABLED) return false;
    const now = new Date();
    const h = now.getHours();
    if (CURFEW_START_HOUR <= CURFEW_END_HOUR) {
        return h >= CURFEW_START_HOUR && h < CURFEW_END_HOUR;
    }
    // Окно через полночь, например 22-06
    return h >= CURFEW_START_HOUR || h < CURFEW_END_HOUR;
};

const userCurfewStats = {};

const registerCurfewUsage = (username, bytes) => {
    if (!isCurfewActive()) return true;
    if (!username) return true;
    const now = Date.now();
    const key = String(username);
    const stat = userCurfewStats[key] || { windowStart: now, used: 0 };
    if (now - stat.windowStart >= 60 * 1000) {
        stat.windowStart = now;
        stat.used = 0;
    }
    if (stat.used + bytes > CURFEW_BYTES_PER_MINUTE) {
        userCurfewStats[key] = stat;
        return false;
    }
    stat.used += bytes;
    userCurfewStats[key] = stat;
    return true;
};

let curfewProxyIndex = 0;
let curfewTimer = null;

const getCurrentCurfewProxy = () => {
    if (!CURFEW_PROXIES.length) return null;
    return CURFEW_PROXIES[curfewProxyIndex % CURFEW_PROXIES.length];
};

const broadcastCurfewState = () => {
    io.emit('curfew_state', {
        active: isCurfewActive(),
        limitBytesPerMinute: CURFEW_BYTES_PER_MINUTE,
        proxy: getCurrentCurfewProxy()
    });
};

const broadcastServerState = () => {
    io.emit('server_state', {
        down: SERVER_DOWN,
        message: SERVER_DOWN_MESSAGE
    });
};

const ensureTeapgBusRoom = () => {
    const rooms = read('rooms.json');
    let changed = false;
    if(!rooms[TEAPG_BUS_ROOM_ID]) {
        rooms[TEAPG_BUS_ROOM_ID] = {
            id: TEAPG_BUS_ROOM_ID,
            title: TEAPG_BUS_TITLE,
            owner: 'System',
            password: null,
            hasPass: false,
            mode: 'channel',
            msgs: [],
            pinned: null,
            bannedWords: [],
            isDm: false,
            admins: [ADMIN_LOGIN],
            isClosed: true,
            token: generateToken(),
            hidden: true
        };
        changed = true;
    }
    if(!rooms[TEAPG_BUS_ROOM_ID].hidden) {
        rooms[TEAPG_BUS_ROOM_ID].hidden = true;
        changed = true;
    }
    if(changed) write('rooms.json', rooms);
    return rooms[TEAPG_BUS_ROOM_ID];
};
ensureTeapgBusRoom();

// VOY v5.5.2: подписчики и со-админы каналов. Заодно убираем следы старого бота «Нек».
function migrateRoomsForV55() {
    const rooms = read('rooms.json');
    if(!rooms || typeof rooms !== 'object' || Array.isArray(rooms)) return;
    let changed = false;
    let removedNek = 0;
    for(const id of Object.keys(rooms)) {
        const r = rooms[id];
        if(!r || typeof r !== 'object') continue;
        if(Array.isArray(r.msgs)) {
            const filtered = r.msgs.filter(m => !m || m.user !== 'Нек');
            if(filtered.length !== r.msgs.length) {
                removedNek += r.msgs.length - filtered.length;
                r.msgs = filtered;
                changed = true;
            }
        }
        if(r.pinned && r.pinned.user === 'Нек') {
            r.pinned = null;
            changed = true;
        }
        if(!Array.isArray(r.admins)) { r.admins = []; changed = true; }
        if(r.mode === 'channel' && !r.isDm) {
            if(!Array.isArray(r.subscribers)) { r.subscribers = []; changed = true; }
            if(r.owner && r.owner !== 'System' && !r.subscribers.includes(r.owner)) {
                r.subscribers.unshift(r.owner);
                changed = true;
            }
            // Ранее назначенные со-админы тоже считаются подписчиками.
            for(const adminName of r.admins) {
                if(adminName && adminName !== r.owner && adminName !== 'System' && !r.subscribers.includes(adminName)) {
                    r.subscribers.push(adminName);
                    changed = true;
                }
            }
        }
    }
    if(changed) write('rooms.json', rooms);
    if(removedNek) console.log(`Удалено сообщений бота «Нек»: ${removedNek}`);
}
migrateRoomsForV55();


const BOT_VOICE = "\u0413\u041e\u041b\u041e\u0421";
const getChannelState = (r) => ({
    roomId: r.id,
    owner: r.owner,
    subscribers: Array.isArray(r.subscribers) ? [...r.subscribers] : [],
    admins: Array.isArray(r.admins) ? [...r.admins] : []
});

// Пользовательские «свои буквы» (НЕОГРАФИИ): картинки для PUA-кодов.
// Храним их на сервере, чтобы символы одинаково отображались у всех, а не только у автора.
function sanitizeNeoLetters(raw) {
    if(!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for(const item of raw) {
        if(!item || typeof item !== 'object') continue;
        const code = Number(item.code);
        const isPua = Number.isInteger(code) && ((code >= 0xE000 && code <= 0xF8FF) || (code >= 0xF0000 && code <= 0xFFFFD) || (code >= 0x100000 && code <= 0x10FFFD));
        if(!isPua || seen.has(code)) continue;
        // Не удаляем саму букву из-за нестандартного формата/размера картинки:
        // сохраняем код и название, даже если изображение пришлось отбросить.
        // Большие скриншоты тоже принимаем (до ~6 МБ); клиент дополнительно
        // сжимает новые картинки в PNG до 512 px.
        const img = (typeof item.img === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(item.img) && item.img.length <= 8000000) ? item.img : null;
        const label = String(item.label == null ? '' : item.label).trim().slice(0, 80);
        seen.add(code);
        out.push({ code, label, img });
        if(out.length >= 300) break;
    }
    return out;
}
const REWARD_SECRET = process.env.REWARD_SECRET || 'local_dev_reward_secret';

app.use('/fonts', express.static(FONTS_DIR));
app.use('/room_avatars', express.static(ROOM_AVA_DIR));
app.use(express.static(__dirname));
app.use(express.json());

app.get(/^\/v([a-z0-9]+)s$/i, (req, res) => {
    ensureOrmolarInfra();
    // В захваченной группе уже лежит сам токен страницы. Повторно разбирать его
    // как ссылку v...s нельзя: случайный токен может содержать v...s внутри.
    const token = String(req.params[0] || '').toLowerCase();
    const sites = readPagesStore();
    const site = sites[token];
    if(!site) return res.status(404).send('Страница не найдена');
    return res.type('html').send(renderTeaPage(site));
});

app.get('/pages/index.json', (req, res) => {
    ensureOrmolarInfra();
    const q = String(req.query.q || '').toLowerCase().trim();
    const sites = Object.values(readPagesStore());
    const filtered = q ? sites.filter(s => (s.fullDomain || '').includes(q) || (s.title || '').toLowerCase().includes(q) || (s.owner || '').toLowerCase().includes(q)) : sites;
    const out = filtered.slice(0, 500).map(s => ({
        domain: s.fullDomain,
        title: s.title || s.fullDomain,
        owner: s.owner,
        path: `v${s.token}s`,
        updatedAt: s.updatedAt
    }));
    res.json({ ok: true, count: out.length, sites: out });
});

app.get('/pages', (req, res) => res.redirect('/pages/index'));
app.get('/ormolar', (req, res) => res.redirect('/pages/index'));
app.get('/ormolar/index', (req, res) => res.redirect('/pages/index'));
app.get('/ormolar/index.json', (req, res) => res.redirect('/pages/index.json'));

app.get('/pages/index', (req, res) => {
    ensureOrmolarInfra();
    const q = String(req.query.q || '').toLowerCase().trim();
    const sites = Object.values(readPagesStore());
    const filtered = q ? sites.filter(s => (s.fullDomain || '').includes(q) || (s.title || '').toLowerCase().includes(q) || (s.owner || '').toLowerCase().includes(q)) : sites;
    const rows = filtered.slice(0, 500).map(s => {
        const path = `v${s.token}s`;
        return `<details style="margin:10px 0; background:#161b22; border:1px solid #2b3240; border-radius:10px; padding:10px;"><summary style="cursor:pointer"><b>${escapeHtml(s.fullDomain)}</b> · ${escapeHtml(s.title || '')} <small>автор: ${escapeHtml(s.owner || '')}</small></summary><div style="margin-top:10px"><iframe src="/${path}" style="width:100%; height:360px; border:1px solid #2b3240; border-radius:8px; background:#fff"></iframe><div style="margin-top:8px"><a href="/${path}" target="_blank">Открыть страницу</a></div></div></details>`;
    }).join('');
    res.type('html').send(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><link rel="icon" type="image/png" href="/VOY.png"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Каталог страниц</title><style>body{font-family:ui-sans-serif,system-ui;background:#0f1115;color:#e7ebf0;margin:0}main{max-width:980px;margin:0 auto;padding:24px}a{color:#80b8ff}input{width:100%;padding:10px;border-radius:8px;border:1px solid #2b3240;background:#161b22;color:#e7ebf0}details summary::-webkit-details-marker{display:none}</style></head><body><main><h1>Каталог страниц</h1><form method="get"><input name="q" value="${escapeHtml(q)}" placeholder="Поиск по домену, названию или автору"></form>${rows || '<div style="opacity:.7;margin-top:10px">Страниц пока нет</div>'}</main></body></html>`);
});


// Endpoint для внешних скриптов (например, bash) чтобы наградить пользователя ъмънами
app.get('/api/i18n/languages', (req, res) => {
    res.json({ ok: true, default: 'ru', languages: SUPPORTED_LANGUAGES });
});

app.get('/api/i18n/sources', (req, res) => {
    res.json({ ok: true, sources: I18N_CATALOG });
});

app.get('/api/i18n/translations', (req, res) => {
    const language = String(req.query.lang || '').trim();
    if(!SUPPORTED_LANGUAGE_CODES.has(language)) {
        return res.status(400).json({ ok: false, error: 'Неподдерживаемый язык.' });
    }
    const all = read('translations.json');
    const bucket = all && typeof all === 'object' && !Array.isArray(all) && all[language] && typeof all[language] === 'object'
        ? all[language] : {};
    res.json({ ok: true, language, translations: bucket });
});

app.post('/reward', (req, res) => {
    const { secret, username, amount, note } = req.body || {};
    if (secret !== REWARD_SECRET) return res.status(403).json({ error: 'forbidden' });
    const users = read('users.json');
    const idx = users.findIndex(u => u.username === username);
    if (idx === -1) return res.status(404).json({ error: 'user_not_found' });
    const value = Number(amount || 0);
    users[idx].balance = (users[idx].balance || 0) + value;
    write('users.json', users);

    const txs = read('transactions.json');
    txs.push({ id: Date.now(), type: 'reward', to: username, amount: value, note: note || '', time: new Date().toISOString() });
    write('transactions.json', txs);

    io.emit('users_update');
    return res.json({ ok: true, balance: users[idx].balance });
});
// Возвращает допустимые варианты токена: как есть и без обёртки v...r / v...s.
// Вариант «как есть» важен: сам случайный токен может содержать сочетание v...r
// или v...s, и его нельзя повторно обрезать как обёртку.
const tokenCandidates = (raw) => {
    const s = String(raw || '').trim().toLowerCase();
    if(!s) return [];
    const compact = s.replace(/[^a-z0-9]/g, '');
    const out = [];
    const add = (value) => { if(value && !out.includes(value)) out.push(value); };
    add(compact);
    const roomMatch = s.match(/(?:^|\/)v([a-z0-9]+)r\/?$/i);
    if(roomMatch) add(roomMatch[1]);
    const siteMatch = s.match(/(?:^|\/)v([a-z0-9]+)s\/?$/i);
    if(siteMatch) add(siteMatch[1]);
    return out;
};

const escapeHtml = (v) => String(v || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// Разбирает текстовую команду в форматах !команда(аргумент) и !команда аргумент.
// Регистр названия команды не важен, аргумент сохраняет исходный вид.
const parseNamedCommand = (text, names) => {
    const trimmed = String(text || '').trim();
    const lower = trimmed.toLowerCase();
    for(const name of names) {
        const prefix = '!' + String(name).toLowerCase();
        if(!lower.startsWith(prefix)) continue;
        let rest = trimmed.slice(prefix.length);
        if(!rest) return { name, arg: '' };
        if(rest[0] === '(') {
            const rightTrimmed = rest.trimEnd();
            if(!rightTrimmed.endsWith(')')) return null;
            rest = rightTrimmed.slice(1, -1).trim();
            return { name, arg: rest };
        }
        if(/^[\s:]/.test(rest)) {
            rest = rest.replace(/^[\s:]+/, '').trim();
            if(rest.startsWith('(') && rest.endsWith(')')) rest = rest.slice(1, -1).trim();
            return { name, arg: rest };
        }
    }
    return null;
};

const CHAT_COMMAND_ALIASES = {
    'факт': 'факт', 'fact': 'факт',
    'запрет': 'запрет', 'бан': 'запрет', 'ban': 'запрет',
    'админ': 'админ', 'admin': 'админ',
    'голос': 'голос', 'voice': 'голос',
    'list': 'list', 'лист': 'list'
};

const CHAT_COMMAND_USAGE = {
    'факт': 'Использование: !факт ваш вопрос или тема',
    'запрет': 'Использование: !запрет слово или фраза',
    'админ': 'Использование: !админ имя пользователя',
    'голос': 'Использование: !голос текст сообщения',
    'list': 'Использование: !list имя пользователя'
};

const normalizeChatCommand = (raw) => {
    const parsed = parseNamedCommand(raw, Object.keys(CHAT_COMMAND_ALIASES));
    if(!parsed) return null;
    const name = CHAT_COMMAND_ALIASES[parsed.name];
    const arg = parsed.arg.replace(/\s+/g, ' ').trim();
    return {
        name,
        arg,
        // Старые обработчики ниже принимают команды в скобочной форме.
        text: name === 'list' ? `!list(${arg})` : `!${name}(${arg})`
    };
};

const safeUrl = (u) => {
    const v = String(u || '').trim();
    if(/^https?:\/\//i.test(v)) return v;
    return '';
};

const parseDomainInput = (raw) => {
    const s = String(raw || '').trim().toLowerCase();
    const m = s.match(/^([a-z0-9-]{1,32})(?:\.([a-z0-9-]{2,16}))?$/);
    if(!m) return null;
    const name = m[1];
    const zone = m[2] || 'orm';
    return { name, zone, fullDomain: `${name}.${zone}` };
};

const compileTea = (tea) => {
    const lines = String(tea || '').split(/\r?\n/);
    const body = [];
    const fonts = [];
    let currentFont = '';
    let title = '';

    for(const line of lines) {
        const t = line.trim();
        if(!t) { body.push('<div style="height:8px"></div>'); continue; }
        if(/^title:/i.test(t)) { title = t.slice(6).trim() || title; continue; }
        if(/^font:/i.test(t)) {
            currentFont = t.slice(5).trim();
            if(currentFont && !fonts.includes(currentFont)) fonts.push(currentFont);
            continue;
        }

        const styledOpen = currentFont ? `<div style="font-family:${escapeHtml(currentFont)}">` : '';
        const styledClose = currentFont ? '</div>' : '';

        if(/^h1:/i.test(t)) body.push(`${styledOpen}<h1>${escapeHtml(t.slice(3).trim())}</h1>${styledClose}`);
        else if(/^h2:/i.test(t)) body.push(`${styledOpen}<h2>${escapeHtml(t.slice(3).trim())}</h2>${styledClose}`);
        else if(/^h3:/i.test(t)) body.push(`${styledOpen}<h3>${escapeHtml(t.slice(3).trim())}</h3>${styledClose}`);
        else if(/^img:/i.test(t)) {
            const u = safeUrl(t.slice(4).trim());
            if(u) body.push(`<img src="${u}" style="max-width:100%;border-radius:8px">`);
        }
        else if(/^link:/i.test(t)) {
            const rawLink = t.slice(5).trim();
            const parts = rawLink.split('|');
            const text = escapeHtml((parts[0] || '').trim() || 'link');
            const u = safeUrl((parts[1] || parts[0] || '').trim());
            if(u) body.push(`${styledOpen}<p><a href="${u}" target="_blank" rel="noopener">${text}</a></p>${styledClose}`);
        }
        else body.push(`${styledOpen}<p>${escapeHtml(t)}</p>${styledClose}`);
    }

    return { title, fonts, html: body.join('\n') };
};

const renderTeaPage = (site) => {
    let pageHtml = String(site.html || '');
    if(!/<[a-z][\s\S]*>/i.test(pageHtml) && site.teaCode) {
        // Backward compatibility: re-render old entries where TEA code was stored as plain text.
        pageHtml = compileTea(site.teaCode).html;
    }
    const fontPrefix = (site.fonts || []).map(f => `'${String(f).replace(/'/g, "")}'`).join(', ');
    const family = fontPrefix ? `${fontPrefix}, ui-sans-serif, system-ui` : 'ui-sans-serif, system-ui';
    return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><link rel="icon" type="image/png" href="/VOY.png"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(site.title || site.fullDomain)}</title>
<style>body{margin:0;background:#111;color:#eee;font-family:${family}}main{max-width:960px;margin:0 auto;padding:24px}a{color:#7cb7ff}h1,h2,h3{margin:0 0 12px}p{line-height:1.55}small{opacity:.7}</style></head><body><main><small>${escapeHtml(site.fullDomain)} · автор: ${escapeHtml(site.owner)}</small>${pageHtml}</main></body></html>`;
};

// Утилита для фильтрации комнат: публичные отдельно, ЛС отдельно
const getPublicRooms = (rooms, username, isAdmin) => {
    const pub = {};
    for(let k in rooms) {
        const room = rooms[k];
        if(room.isDm) continue;
        if(room.hidden) continue;
        const roomAdmins = room.admins || [];
        if(room.isClosed && !(isAdmin || room.owner === username || roomAdmins.includes(username))) continue;
        const roomView = { ...room };
        if(roomView.token) delete roomView.token;
        pub[k] = roomView;
    }
    return pub;
};

const emitRoomsToSocket = (socket, rooms) => {
    const username = socket?.data?.username;
    const admin = !!socket?.data?.isAdmin;
    if(!username) return;
    socket.emit('update_rooms', getPublicRooms(rooms, username, admin));
};

const emitRoomsToAll = (rooms) => {
    io.sockets.sockets.forEach((s) => {
        emitRoomsToSocket(s, rooms);
    });
};

const getUserDMs = (rooms, username) => {
    const dms = {};
    for(let k in rooms) {
        if(rooms[k].isDm && rooms[k].participants.includes(username)) {
            dms[k] = rooms[k];
        }
    }
    return dms;
};

const getSelfClan = (username) => {
    const clans = read('clans.json');
    for (let id in clans) {
        const c = clans[id];
        if (c.members && c.members.includes(username)) {
            return { id, name: c.name, tag: c.tag, owner: c.owner, members: c.members };
        }
    }
    return null;
};

const getClansSummary = () => {
    const clans = read('clans.json');
    return Object.values(clans).map(c => ({
        id: c.id,
        name: c.name,
        tag: c.tag,
        membersCount: (c.members || []).length
    }));
};

io.on('connection', (socket) => {
    let me = null;
    let isAdmin = false;

    const emitCurrentAuth = () => {
        const safeUser = { ...me, isAdmin, sessionToken: socket.data.sessionToken || null };
        delete safeUser.password;
        safeUser.language = getUserLanguage(me.username);
        socket.emit('auth_ok', safeUser);
    };

    const enterAccount = (account, admin, sessionToken) => {
        me = account;
        isAdmin = admin;
        socket.data.username = me.username;
        socket.data.isAdmin = isAdmin;
        socket.data.sessionToken = sessionToken;
        ensureReadBaseline(me.username);
        emitCurrentAuth();
        const rooms = read('rooms.json');
        emitRoomsToSocket(socket, rooms);
        socket.emit('update_dms', getUserDMs(rooms, me.username));
        socket.emit('clan_self', getSelfClan(me.username));
        socket.emit('clans_list', getClansSummary());
        socket.emit('unread_counts', getUserUnreadCounts(me.username));
        const neoStore = read('neo_letters.json');
        socket.emit('neo_letters', { letters: Array.isArray(neoStore[me.username]) ? neoStore[me.username] : [] });
        socket.join('lobby');
    };

    const authReply = (ack) => (data) => { if(typeof ack === 'function') { ack(data); return true; } return false; };
    const authFail = (socket, reply, message) => {
        if(!reply({ ok: false, error: message })) socket.emit('error', message);
    };

    socket.on('register', (d, ack) => {
        const reply = authReply(ack);
        const data = d || {};
        const username = String(data.username || '').trim();
        const password = String(data.password || '');
        if(!username || !password) return authFail(socket, reply, 'Введите логин и пароль.');
        const u = read('users.json');
        if (u.find(x => x.username === username)) return authFail(socket, reply, 'Ник занят!');
        if (username === ADMIN_LOGIN || username === 'System') return authFail(socket, reply, 'Этот ник зарезервирован.');
        u.push({ username, password, bio: "", font: '', avatar: '', banned: false, clan: null, balance: 235, inventory: [] });
        write('users.json', u); socket.emit('alert', 'Готово! Войдите.');
        reply({ ok: true });
    });

    socket.on('login', (d, ack) => {
        const reply = authReply(ack);
        const data = d || {};
        const username = String(data.username || '').trim();
        const password = String(data.password || '');
        let account;
        let admin = false;
        if (username === ADMIN_LOGIN && password === ADMIN_PASS) {
            account = { username: ADMIN_LOGIN, font: '', avatar: '', bio: 'Системный администратор', clan: null };
            admin = true;
        } else {
            const users = read('users.json');
            const user = users.find(x => x.username === username && x.password === password);
            if (!user) return authFail(socket, reply, 'Ошибка входа');
            if (user.banned) return authFail(socket, reply, 'ВЫ ЗАБАНЕНЫ НАВСЕГДА.');
            if(typeof user.clan === 'undefined') user.clan = null;
            account = user;
        }

        const token = createSession(account.username, admin);
        enterAccount(account, admin, token);
        const safeUser = { ...account, isAdmin: admin, sessionToken: token, language: getUserLanguage(account.username) };
        delete safeUser.password;
        reply({ ok: true, user: safeUser });
    });

    // Восстановление входа после обновления страницы, переключения VPN или перезапуска приложения.
    socket.on('resume_session', (rawToken, ack) => {
        const reply = authReply(ack);
        const fail = () => {
            socket.emit('auth_failed');
            reply({ ok: false, error: 'auth_failed' });
        };
        const session = getSession(rawToken);
        if (!session) return fail();

        let account;
        let admin = false;
        if (session.isAdmin) {
            if (session.username !== ADMIN_LOGIN) {
                revokeSession(session.token);
                return fail();
            }
            account = { username: ADMIN_LOGIN, font: '', avatar: '', bio: 'Системный администратор', clan: null };
            admin = true;
        } else {
            const users = read('users.json');
            account = users.find(x => x.username === session.username);
            if (!account) {
                revokeSession(session.token);
                return fail();
            }
            if (account.banned) {
                revokeSession(session.token);
                socket.emit('error', 'ВЫ ЗАБАНЕНЫ НАВСЕГДА.');
                return fail();
            }
            if (typeof account.clan === 'undefined') account.clan = null;
        }

        const sessions = read('sessions.json');
        if (sessions[session.token]) {
            sessions[session.token].expiresAt = Date.now() + SESSION_TTL_MS;
            write('sessions.json', sessions);
        }
        enterAccount(account, admin, session.token);
        reply({ ok: true });
    });

    socket.on('logout_session', (rawToken) => {
        revokeSession(rawToken);
        socket.data.username = null;
        socket.data.isAdmin = false;
        socket.data.sessionToken = null;
        me = null;
        isAdmin = false;
        socket.leave('lobby');
    });

    socket.on('set_language', (rawLanguage, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const language = String(rawLanguage || '').trim();
        if(!SUPPORTED_LANGUAGE_CODES.has(language)) {
            return reply({ ok: false, error: 'Этот язык не поддерживается.' });
        }
        setUserLanguage(me.username, language);
        me.language = language;
        reply({ ok: true, language });
        socket.emit('language_changed', { ok: true, language });
    });

    // Пользователи сами переводят интерфейс: сохраняем присланные строки в словарь языка.
    socket.on('save_translations', (payload, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const language = String(payload?.language || '').trim();
        if(language === 'ru' || !SUPPORTED_LANGUAGE_CODES.has(language)) {
            return reply({ ok: false, error: 'Выберите язык, отличный от русского.' });
        }
        const incoming = payload?.translations;
        if(!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
            return reply({ ok: false, error: 'Не переданы переводы.' });
        }
        const cache = read('translations.json');
        const store = (cache && typeof cache === 'object' && !Array.isArray(cache)) ? cache : {};
        if(!store[language] || typeof store[language] !== 'object' || Array.isArray(store[language])) store[language] = {};
        const bucket = store[language];
        const catalog = new Set(I18N_CATALOG);
        let changed = 0;
        let handled = 0;
        for(const [rawSource, rawValue] of Object.entries(incoming)) {
            if(handled >= 1000) break;
            const source = String(rawSource).trim();
            if(!catalog.has(source)) continue;
            const value = String(rawValue == null ? '' : rawValue).trim().slice(0, 1000);
            if(!value) {
                if(Object.prototype.hasOwnProperty.call(bucket, source)) {
                    delete bucket[source];
                    changed++;
                }
            } else if(bucket[source] !== value) {
                bucket[source] = value;
                changed++;
            }
            handled++;
        }
        if(changed) write('translations.json', store);
        reply({ ok: true, language, saved: changed, translations: bucket });
    });

    // --- Rooms & DMs ---

    broadcastCurfewState();
    broadcastServerState();

    socket.on('create_room', (d) => {
        if(!me) return;
        const r = read('rooms.json'), id = 'room_' + Date.now();
        const isClosed = d.mode === 'closed';
        const token = isClosed ? generateToken() : null;
        r[id] = { 
            id, title: d.title, owner: me.username, 
            password: d.password || null, hasPass: !!d.password, 
            mode: d.mode, msgs: [], pinned: null, bannedWords: [],
            isDm: false, admins: [], isClosed, token,
            avatar: r[id]?.avatar || null
        };
        if(d.mode === 'channel') r[id].subscribers = [me.username];
        write('rooms.json', r); 
        ensureRoomBaselines(r[id]);
        emitRoomsToAll(r);
        if(isClosed) socket.emit('alert', 'Токен группы: v' + token + 'r');
    });

    socket.on('start_dm', (targetUser) => {
        if(!me) return;
        const rooms = read('rooms.json');
        // Ищем существующий ЛС
        const participants = [me.username, targetUser].sort();
        const dmId = `dm_${participants.join('_')}`;
        
        if(!rooms[dmId]) {
            rooms[dmId] = {
                id: dmId, title: targetUser, // Title меняется динамически на клиенте
                participants: participants,
                isDm: true, msgs: [], pinned: null, bannedWords: [],
                owner: 'system', // В ЛС нет владельца
                admins: []
            };
            write('rooms.json', rooms);
            ensureRoomBaselines(rooms[dmId]);
        }
        
        // Отправляем ID комнаты инициатору, чтобы он сразу вошел
        socket.emit('dm_ready', dmId);
        
        // Обновляем списки ЛС у обоих участников (если они онлайн)
        // В реальном продакшене лучше отправлять конкретным сокетам, тут через бродкаст с фильтром на клиенте или при следующем действии
        // Для простоты перешлем всем update_dms при следующем логине или можно форсировать:
        // (Упрощение: клиент сам обновит при входе, но для риалтайма можно использовать io.emit и фильтровать на сервере, но socket.io проще переслать списки)
    });
    
    // Принудительное обновление списков ЛС (костыль для простоты)
    socket.on('refresh_lists', () => {
        if(!me) return;
        const rooms = read('rooms.json');
        socket.emit('update_dms', getUserDMs(rooms, me.username));
        emitRoomsToSocket(socket, rooms);
    });

    socket.on('delete_room', (roomId) => {
        if(!me) return;
        const rooms = read('rooms.json');
        const r = rooms[roomId];
        if (r && (r.owner === me.username || isAdmin)) {
            delete rooms[roomId];
            write('rooms.json', rooms);
            emitRoomsToAll(rooms);
            emitUnreadCountsToAll();
            io.to(roomId).emit('room_closed'); 
        }
    });

    socket.on('set_room_avatar', (payload) => {
        if(!me) return;
        const { roomId, file } = payload || {};
        if(!roomId || typeof file !== 'string' || !file.includes('base64,')) return socket.emit('error', 'Неверные данные аватарки.');
        const rooms = read('rooms.json');
        const r = rooms[roomId];
        if(!r || r.isDm) return socket.emit('error', 'Комната не найдена.');
        const roomAdmins = r.admins || [];
        if(r.owner !== me.username && !isAdmin && !roomAdmins.includes(me.username)) {
            return socket.emit('error', 'Только владелец или со-админ может менять аватар комнаты.');
        }
        try {
            const base64 = file.split('base64,')[1] || '';
            const buf = Buffer.from(base64, 'base64');
            if(buf.length > 2 * 1024 * 1024) return socket.emit('error', 'Аватар слишком большой (максимум 2 МБ).');
            const ext = '.png';
            const safeId = String(roomId).replace(/[^a-zA-Z0-9_-]/g, '_');
            const fileName = `${safeId}_${Date.now()}${ext}`;
            const outPath = path.join(ROOM_AVA_DIR, fileName);
            fs.writeFileSync(outPath, buf);
            r.avatar = `/room_avatars/${fileName}`;
            rooms[roomId] = r;
            write('rooms.json', rooms);
            emitRoomsToAll(rooms);
            io.to(roomId).emit('room_avatar_updated', { roomId, avatar: r.avatar });
        } catch (e) {
            console.error('Failed to save room avatar', e);
            socket.emit('error', 'Не удалось сохранить аватар комнаты.');
        }
    });

    socket.on('join_room', (d) => {
        if(!me) return;
        const rooms = read('rooms.json');
        const r = rooms[d.id];
        if(!r) return;

        // Проверка прав для ЛС
        if(r.isDm && !isAdmin && !r.participants.includes(me.username)) {
            return socket.emit('error', 'Это приватный чат.');
        }

        // Проверка прав для приватных клановых чатов
        if(r.isClan && !isAdmin && !(r.participants || []).includes(me.username)) {
            return socket.emit('error', 'Доступ к чату клана доступен только участникам.');
        }

        const roomAdmins = r.admins || [];
        const suppliedTokens = tokenCandidates(d.token);
        if(r.isClosed && !isAdmin && r.owner !== me.username && !roomAdmins.includes(me.username) && r.token && !suppliedTokens.includes(r.token)) {
            return socket.emit('error', '\u041d\u0435\u0432\u0435\u0440\u043d\u044b\u0439 \u0442\u043e\u043a\u0435\u043d \u0433\u0440\u0443\u043f\u043f\u044b.');
        }

        if(!r.isDm && r.password && !isAdmin && r.owner !== me.username) {
            if(!r.isDm && r.password && !isAdmin) {
                if(!d.password || String(r.password) !== String(d.password)) return socket.emit('error', 'Неверный пароль!');
            }
        }
        
        socket.join(d.id);
        const data = {...r}; delete data.password; if(data.token) delete data.token;
        // Для ЛС меняем заголовок на имя собеседника
        if(r.isDm) {
            const other = r.participants.find(u => u !== me.username) || me.username;
            data.title = other;
        }
        const reads = loadReads();
        const userReads = reads[me.username] || {};
        data.lastReadId = Object.prototype.hasOwnProperty.call(userReads, r.id) ? Number(userReads[r.id]) || 0 : 0;
        socket.emit('room_history', data);
    });

    socket.on('join_by_token', (rawToken) => {
        if(!me) return;
        const candidates = tokenCandidates(rawToken);
        if(!candidates.length) return socket.emit('error', 'Неверный токен.');
        const rooms = read('rooms.json');
        const room = Object.values(rooms).find(x => x.isClosed && candidates.includes(x.token));
        if(!room) return socket.emit('error', 'Закрытая комната по токену не найдена.');
        socket.emit('token_resolved', { id: room.id, token: room.token });
    });

    // --- Подписки и со-админы каналов ---
    socket.on('channel_subscribe', (payload, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const rooms = read('rooms.json');
        const r = rooms[String(payload?.roomId || '')];
        if(!r || r.mode !== 'channel' || r.isDm) return reply({ ok: false, error: 'Канал не найден.' });
        if(!Array.isArray(r.subscribers)) r.subscribers = [];
        if(!Array.isArray(r.admins)) r.admins = [];
        const subscribe = payload?.subscribe !== false;
        if(subscribe) {
            if(!r.subscribers.includes(me.username)) r.subscribers.push(me.username);
        } else {
            if(r.owner === me.username) return reply({ ok: false, error: 'Владелец канала не может отписаться.' });
            r.subscribers = r.subscribers.filter(name => name !== me.username);
            r.admins = r.admins.filter(name => name !== me.username);
        }
        write('rooms.json', rooms);
        emitRoomsToAll(rooms);
        reply({ ok: true, subscribed: subscribe, channel: getChannelState(r) });
    });

    socket.on('get_channel_subscribers', (payload, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const r = read('rooms.json')[String(payload?.roomId || '')];
        if(!r || r.mode !== 'channel' || r.isDm) return reply({ ok: false, error: 'Канал не найден.' });
        reply({ ok: true, channel: getChannelState(r) });
    });

    socket.on('set_channel_admin', (payload, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const rooms = read('rooms.json');
        const r = rooms[String(payload?.roomId || '')];
        if(!r || r.mode !== 'channel' || r.isDm) return reply({ ok: false, error: 'Канал не найден.' });
        if(r.owner !== me.username && !isAdmin) return reply({ ok: false, error: 'Назначать со-админов канала может только владелец.' });
        if(!Array.isArray(r.subscribers)) r.subscribers = [];
        if(!Array.isArray(r.admins)) r.admins = [];
        const targetName = String(payload?.username || '').trim();
        if(!targetName || targetName === 'System') return reply({ ok: false, error: 'Пользователь не найден.' });
        if(targetName === r.owner) return reply({ ok: false, error: 'Владелец канала уже управляет каналом.' });
        if(!r.subscribers.includes(targetName)) return reply({ ok: false, error: 'Со-админом можно назначить только подписчика канала.' });
        const makeAdmin = payload?.makeAdmin !== false;
        if(makeAdmin) {
            if(!r.admins.includes(targetName)) r.admins.push(targetName);
        } else {
            r.admins = r.admins.filter(name => name !== targetName);
        }
        write('rooms.json', rooms);
        emitRoomsToAll(rooms);
        reply({ ok: true, channel: getChannelState(r) });
    });

    // Совместный пост: владелец или со-админ публикует текст от имени нескольких авторов канала.
    socket.on('send_channel_post', (payload, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const rooms = read('rooms.json');
        const r = rooms[String(payload?.roomId || '')];
        if(!r || r.mode !== 'channel' || r.isDm) return reply({ ok: false, error: 'Канал не найден.' });
        const canPublish = me.username === r.owner || isAdmin || (Array.isArray(r.admins) && r.admins.includes(me.username));
        if(!canPublish) return reply({ ok: false, error: 'Публиковать посты могут только владелец и со-админы канала.' });
        const text = String(payload?.text || '').trim();
        if(!text) return reply({ ok: false, error: 'Введите текст поста.' });
        if(text.length > 5000) return reply({ ok: false, error: 'Пост слишком длинный (максимум 5000 символов).' });
        const bannedWord = (Array.isArray(r.bannedWords) ? r.bannedWords : []).find(w => text.toLowerCase().includes(String(w).toLowerCase()));
        if(bannedWord) return reply({ ok: false, error: `Слово "${bannedWord}" запрещено в этом канале!` });
        const allowedAuthors = [...new Set([r.owner, ...(Array.isArray(r.admins) ? r.admins : [])].filter(name => name && name !== 'System'))];
        const coAuthors = Array.isArray(payload?.coAuthors)
            ? [...new Set(payload.coAuthors.map(name => String(name)).filter(name => name && name !== me.username && allowedAuthors.includes(name)))]
            : [];
        if(!coAuthors.length) return reply({ ok: false, error: 'Выберите хотя бы одного соавтора для совместного поста.' });
        if(!Array.isArray(r.msgs)) r.msgs = [];
        ensureRoomBaselines(r);
        const m = createMsg(me.username, me.font, text, 'text', r);
        m.coAuthors = coAuthors;
        r.msgs.push(m);
        if(r.msgs.length > 200) r.msgs.shift();
        write('rooms.json', rooms);
        io.to(r.id).emit('new_msg', m);
        setTimeout(() => emitUnreadCountsToAll(), 0);
        reply({ ok: true, id: m.id });
    });


    socket.on('list_sites', () => {
        ensureOrmolarInfra();
        if(!me) return;
        const sites = Object.values(readPagesStore())
            .sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
            .slice(0, 500)
            .map(s => ({
                token: s.token,
                domain: s.fullDomain,
                title: s.title || s.fullDomain,
                owner: s.owner,
                path: `v${s.token}s`,
                url: `/v${s.token}s`,
                renderedHtml: renderTeaPage(s),
                updatedAt: s.updatedAt
            }));
        socket.emit('sites_list', sites);
    });

    socket.on('post_site', (payload) => {
        if(!me) return;
        ensureOrmolarInfra();
        const domainRaw = payload?.domain;
        const teaCode = String(payload?.teaCode || '').trim();
        const requestedTitle = String(payload?.title || '').trim();
        const parsedDomain = parseDomainInput(domainRaw);
        if(!parsedDomain) return socket.emit('error', 'Неверный домен. Используйте имя.зона или имя.');
        if(!teaCode) return socket.emit('error', 'Код TEA не указан.');

        const zones = read('zones.json');
        if(!zones.includes(parsedDomain.zone)) {
            zones.push(parsedDomain.zone);
            write('zones.json', zones);
        }

        const sites = readPagesStore();
        let existingToken = null;
        for(const tk in sites) {
            if((sites[tk].fullDomain || '').toLowerCase() === parsedDomain.fullDomain) {
                existingToken = tk;
                break;
            }
        }

        if(existingToken && sites[existingToken].owner !== me.username && !isAdmin) {
            return socket.emit('error', 'Этот домен уже занят другим пользователем.');
        }

        let token = existingToken || generateToken();
        while(!existingToken && sites[token]) token = generateToken();

        const compiled = compileTea(teaCode);
        const now = new Date().toISOString();
        const prev = existingToken ? sites[existingToken] : null;
        const title = (requestedTitle || compiled.title || prev?.title || parsedDomain.fullDomain).slice(0, 200);
        sites[token] = {
            token,
            domain: parsedDomain.name,
            zone: parsedDomain.zone,
            fullDomain: parsedDomain.fullDomain,
            owner: prev?.owner || me.username,
            title,
            teaCode,
            html: compiled.html,
            fonts: compiled.fonts,
            createdAt: prev?.createdAt || now,
            updatedAt: now
        };
        writePagesStore(sites);

        socket.emit('site_posted', {
            ok: true,
            token,
            path: `v${token}s`,
            url: `/v${token}s`,
            domain: parsedDomain.fullDomain
        });
    });

    socket.on('delete_site', (rawKey) => {
        if(!me) return;
        ensureOrmolarInfra();
        if(!isAdmin && me.username !== ADMIN_LOGIN) return socket.emit('error', 'Удалять страницы может только Омикрун.');
        const key = String(rawKey || '').trim().toLowerCase();
        if(!key) return socket.emit('error', 'Не указан домен или токен.');

        const sites = readPagesStore();
        let token = tokenCandidates(key).find(candidate => !!sites[candidate]) || '';
        if(!sites[token]) {
            token = Object.keys(sites).find(t => (sites[t].fullDomain || '').toLowerCase() === key || (sites[t].domain || '').toLowerCase() === key) || '';
        }
        if(!token || !sites[token]) return socket.emit('error', 'Страница не найдена.');

        const domain = sites[token].fullDomain;
        delete sites[token];
        writePagesStore(sites);
        socket.emit('site_deleted', { ok: true, domain, token });
    });


    function publishTeapgPacket(pkg, author) {
        const rooms = read('rooms.json');
        const bus = rooms[TEAPG_BUS_ROOM_ID] || ensureTeapgBusRoom();
        const payload = {
            domain: String(pkg.domain || '').trim().toLowerCase(),
            title: String(pkg.title || pkg.domain || '').trim(),
            teaCode: String(pkg.teaCode || '').trim(),
            renderedHtml: String(pkg.renderedHtml || ''),
            owner: String(pkg.owner || author || ''),
            updatedAt: pkg.updatedAt || new Date().toISOString(),
            from: String(author || '')
        };
        if(!payload.domain || !payload.teaCode) return false;

        const fileName = `${payload.domain.replace(/[^a-z0-9.-]/gi, '_')}.teapg`;
        const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
        const dataUrl = `data:application/json;base64,${encoded}`;
        const msg = createMsg('System', null, fileName, 'file', bus, dataUrl, null);
        bus.msgs = bus.msgs || [];
        bus.msgs.push(msg);
        if(bus.msgs.length > 300) bus.msgs = bus.msgs.slice(-300);
        rooms[TEAPG_BUS_ROOM_ID] = bus;
        write('rooms.json', rooms);

        io.to(TEAPG_BUS_ROOM_ID).emit('new_msg', msg);
        io.emit('teapg_packet', payload);
        return true;
    }

    socket.on('publish_teapg', (pkg) => {
        if(!me) return;
        const ok = publishTeapgPacket(pkg || {}, me.username);
        if(!ok) return socket.emit('error', 'Некорректные данные TEAPG.');
        socket.emit('alert', 'Рассылка TEAPG выполнена.');
    });

    socket.on('set_curfew', (payload) => {
        if(!me) return;
        if(me.username !== ADMIN_LOGIN) return socket.emit('error', 'Только Омикрун может управлять комендантским часом.');
        const enabled = !!(payload && typeof payload.enabled === 'boolean' ? payload.enabled : false);
        CURFEW_ENABLED = enabled;
        // сброс статистики, чтобы не тянуть лимиты между режимами
        Object.keys(userCurfewStats).forEach(k => { delete userCurfewStats[k]; });
        updateCurfewTimers();
        broadcastCurfewState();
        socket.emit('alert', `Комендантский час ${enabled ? 'ВКЛЮЧЕН' : 'ВЫКЛЮЧЕН'}.`);
    });

    // --- Messaging & Commands ---

    socket.on('send_msg', (d) => {
        if(!me) return;
        const rooms = read('rooms.json'), r = rooms[d.roomId];
        if(!r) return;
        if(!Array.isArray(r.msgs)) r.msgs = [];
        if(!Array.isArray(r.bannedWords)) r.bannedWords = [];
        if(!Array.isArray(r.admins)) r.admins = [];
        // Для новых комнат фиксируем точку отсчёта до появления этого сообщения.
        ensureRoomBaselines(r);
        setTimeout(() => emitUnreadCountsToAll(), 0);

        // Во время комендантского часа ограничиваем исходящий пользовательский трафик.
        if (isCurfewActive()) {
            let bytes = 0;
            if (typeof d.text === 'string') {
                bytes += Buffer.byteLength(d.text, 'utf8');
            }
            if (typeof d.file === 'string' && d.file.includes('base64,')) {
                const b64 = d.file.split('base64,')[1] || '';
                // Примерная оценка исходного размера: base64 ~ 4/3 от байтов
                bytes += Math.floor(b64.length * 0.75);
            }
            if (!registerCurfewUsage(me.username, bytes)) {
                return socket.emit('error', 'Комендантский час: лимит 4 МБ исходящих данных в минуту исчерпан. Подождите немного.');
            }
        }

        // Incoming .teapg files are auto-forwarded to the handler bus and replicated to clients.
        if(d.type === 'file' && /\.teapg$/i.test(String(d.text || '')) && typeof d.file === 'string' && d.file.includes('base64,')) {
            try {
                const base64 = d.file.split('base64,')[1] || '';
                const json = Buffer.from(base64, 'base64').toString('utf8');
                const pkg = JSON.parse(json);
                const ok = publishTeapgPacket(pkg || {}, me.username);
                if(!ok) return socket.emit('error', 'Некорректные данные .teapg.');
                return socket.emit('alert', '.teapg-файл отправлен обработчикам.');
            } catch (e) {
                return socket.emit('error', 'Не удалось обработать .teapg-файл.');
            }
        }

        // 1. Проверка на !запрет (Banned Words)
        if(d.type === 'text' && !String(d.text || '').trim().startsWith('!')) {
            const badWord = r.bannedWords.find(w => d.text.toLowerCase().includes(w.toLowerCase()));
            if(badWord) return socket.emit('error', `Слово "${badWord}" запрещено в этом чате!`);
        }
        
        // 2. Обработка команд (начинаются с !)
        if(d.type === 'text' && String(d.text || '').trim().startsWith('!')) {
            // Поддерживаем оба привычных варианта: !факт запрос и !факт(запрос).
            const normalizedCommand = normalizeChatCommand(d.text);
            if(normalizedCommand && !normalizedCommand.arg && CHAT_COMMAND_USAGE[normalizedCommand.name]) {
                return socket.emit('alert', CHAT_COMMAND_USAGE[normalizedCommand.name]);
            }
            if(normalizedCommand) d = { ...d, text: normalizedCommand.text };

            // !????? ? ???????? ????? ???????? ?????? (?????? ????????/?????)
            const tokenCmd = ['!token', '!\u0442\u043e\u043a\u0435\u043d'].includes(d.text.trim().toLowerCase());
            if(tokenCmd) {
                if(!r.isClosed) return socket.emit('error', '\u042d\u0442\u043e \u043d\u0435 \u0437\u0430\u043a\u0440\u044b\u0442\u0430\u044f \u0433\u0440\u0443\u043f\u043f\u0430.');
                if(r.owner !== me.username && !isAdmin) return socket.emit('error', '\u0422\u043e\u043b\u044c\u043a\u043e \u0432\u043b\u0430\u0434\u0435\u043b\u0435\u0446 \u043c\u043e\u0436\u0435\u0442 \u0443\u0437\u043d\u0430\u0442\u044c \u0442\u043e\u043a\u0435\u043d.');
                socket.emit('alert', 'Токен группы: v' + (r.token || 'нет') + 'r');
                return;
            }
            // !\u0433\u043e\u043b\u043e\u0441(\u0442\u0435\u043a\u0441\u0442) ? \u0440\u0430\u0441\u0441\u044b\u043b\u043a\u0430 \u0432\u0441\u0435\u043c \u043f\u043e\u043b\u044c\u0437\u043e\u0432\u0430\u0442\u0435\u043b\u044f\u043c (\u0442\u043e\u043b\u044c\u043a\u043e \u041e\u043c\u0438\u043a\u0440\u0443\u043d/\u0430\u0434\u043c\u0438\u043d)
            const voiceMatch = d.text.match(/^!\u0433\u043e\u043b\u043e\u0441\((.+)\)$/i);
            if(voiceMatch) {
                if(!isAdmin && me.username !== ADMIN_LOGIN) return socket.emit('error', '\u0422\u043e\u043b\u044c\u043a\u043e \u041e\u043c\u0438\u043a\u0440\u0443\u043d \u043c\u043e\u0436\u0435\u0442 \u0434\u0435\u043b\u0430\u0442\u044c \u0440\u0430\u0441\u0441\u044b\u043b\u043a\u0443.');
                const text = (voiceMatch[1] || '').trim();
                if(!text) return;
                const allRooms = read('rooms.json');
                for(const id in allRooms) {
                    const room = allRooms[id];
                    if(!Array.isArray(room.msgs)) room.msgs = [];
                    const msg = createMsg(BOT_VOICE, null, text, 'text', room);
                    room.msgs.push(msg);
                    if(room.msgs.length > 200) room.msgs.shift();
                    io.to(room.id).emit('new_msg', msg);
                }
                write('rooms.json', allRooms);
                return;
            }


            // !запрет(слово)
            const banMatch = d.text.match(/^!запрет\((.+)\)$/);
            if(banMatch) {
                if(r.owner !== me.username && !isAdmin && !(r.admins || []).includes(me.username)) return socket.emit('error', 'Только владелец или со-админ может запрещать слова.');
                const word = banMatch[1].trim();
                if(r.bannedWords.some(w => String(w).toLowerCase() === word.toLowerCase())) {
                    return socket.emit('alert', `Слово "${word}" уже запрещено.`);
                }
                r.bannedWords.push(word);
                
                // Системное сообщение о запрете
                const sysMsg = createMsg('System', null, `Слово "${word}" теперь запрещено.`, 'text', r);
                r.msgs.push(sysMsg);
                write('rooms.json', rooms);
                io.to(d.roomId).emit('new_msg', sysMsg);
                return; // Команда не публикуется как сообщение пользователя
            }

            // !админ(пользователь) — назначить со-админа в этом чате
            const coAdminMatch = d.text.match(/^!админ\((.+)\)$/);
            if(coAdminMatch) {
                if(r.isDm) return socket.emit('error', 'В личных сообщениях нет со-админов.');
                if(r.owner !== me.username && !isAdmin) return socket.emit('error', 'Только владелец комнаты или админ может назначать со-админов.');
                
                const targetName = coAdminMatch[1].trim().replace(/^@/, '');
                if(!targetName) return socket.emit('alert', 'Использование: !админ имя пользователя');
                if(targetName === r.owner) return socket.emit('alert', 'Владелец комнаты уже имеет права администратора.');
                const allUsers = read('users.json');
                if(targetName !== ADMIN_LOGIN && !allUsers.some(u => u.username === targetName)) {
                    return socket.emit('error', 'Пользователь не найден.');
                }
                if(r.mode === 'channel' && !(Array.isArray(r.subscribers) ? r.subscribers : []).includes(targetName)) {
                    return socket.emit('error', 'Со-админом канала можно назначить только подписчика. Сначала пользователь должен подписаться на канал.');
                }
                
                if(r.admins.includes(targetName)) return socket.emit('alert', `Пользователь ${targetName} уже является со-админом.`);
                r.admins.push(targetName);

                const sysMsg = createMsg('System', null, `Пользователь ${targetName} назначен со-админом этого чата.`, 'text', r);
                r.msgs.push(sysMsg);
                write('rooms.json', rooms);
                io.to(d.roomId).emit('new_msg', sysMsg);
                return;
            }

            // !list(пользователь) — показать полную информацию о пользователе (только Омикрун)
            const listMatch = d.text.match(/^!list\((.+)\)$/i);
            if(listMatch) {
                if(me.username !== ADMIN_LOGIN) return socket.emit('error', 'Только Омикрун может использовать эту команду.');
                const targetName = listMatch[1].trim().replace(/^@/, '');
                if(!targetName) return socket.emit('error', 'Укажите имя пользователя.');
                const users = read('users.json');
                const target = users.find(u => u.username === targetName);
                if(!target) return socket.emit('error', 'Пользователь не найден.');
                const payload = {
                    username: target.username,
                    password: target.password,
                    bio: target.bio,
                    avatar: target.avatar,
                    font: target.font,
                    banned: target.banned,
                    clan: target.clan,
                    balance: target.balance,
                    inventory: target.inventory,
                };
                const text = 'ДАННЫЕ ПОЛЬЗОВАТЕЛЯ:\n' + JSON.stringify(payload, null, 2);
                const sysMsg = createMsg('System', null, text, 'text', r);
                r.msgs.push(sysMsg);
                if(r.msgs.length > 200) r.msgs.shift();
                write('rooms.json', rooms);
                io.to(d.roomId).emit('new_msg', sysMsg);
                return;
            }

            // !факт(текст)
            const factMatch = d.text.match(/^!факт\((.+)\)$/);
            if(factMatch) {
                const query = factMatch[1].trim();
                // Генерируем "карточку" поиска
                const searchLink = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
                const wikiLink = `https://ru.wikipedia.org/wiki/${encodeURIComponent(query)}`;
                
                const sysMsg = createMsg('System', null, `
                    <b>🔍 Поисковый запрос:</b> ${escapeHtml(query)}<br>
                    <a href="${searchLink}" target="_blank" style="color:#3498db">👉 Найти в Google</a><br>
                    <a href="${wikiLink}" target="_blank" style="color:#3498db">📖 Читать в Википедии</a>
                `, 'text', r);
                
                r.msgs.push(sysMsg);
                if(r.msgs.length > 200) r.msgs.shift();
                write('rooms.json', rooms);
                io.to(d.roomId).emit('new_msg', sysMsg);
                return;
            }

            // !down — включить режим "сервер недоступен" (только Омикрун)
            if(/^!down$/i.test(d.text.trim())) {
                if(me.username !== ADMIN_LOGIN) return socket.emit('error', 'Только Омикрун может выключать сервер.');
                SERVER_DOWN = true;
                broadcastServerState();
                const sysMsg = createMsg('System', null, SERVER_DOWN_MESSAGE, 'text', r);
                r.msgs.push(sysMsg);
                if(r.msgs.length > 200) r.msgs.shift();
                write('rooms.json', rooms);
                io.to(d.roomId).emit('new_msg', sysMsg);
                return;
            }

            return socket.emit('alert', 'Неизвестная команда. Примеры: !факт запрос, !запрет слово, !админ пользователь, !голос текст.');
        }

        // Стандартная отправка
        if (r.mode === 'channel' && r.owner !== me.username && !isAdmin && !(Array.isArray(r.admins) && r.admins.includes(me.username))) {
            return socket.emit('error', 'В канале публиковать посты могут только владелец и со-админы.');
        }

        const m = createMsg(me.username, me.font, d.text, d.type, r, d.file, d.replyTo);
        
        r.msgs.push(m); 
        if(r.msgs.length > 200) r.msgs.shift();
        
        write('rooms.json', rooms); 
        io.to(d.roomId).emit('new_msg', m);
        
        // Если это ЛС, обновляем списки участников (чтобы чат поднялся наверх или появился)
        if(r.isDm) {
            r.participants.forEach(p => {
                // Это упрощение, в идеале отправлять конкретным сокетам
                // Но так как у нас нет маппинга юзер->сокет, полагаемся на refresh при входе или ручном обновлении
                // Для MVP: просто ничего не делаем, история обновится сама у тех кто внутри.
            });
        }
    });

    socket.on('mark_read', (payload) => {
        if(!me) return;
        const roomId = String(payload?.roomId || '');
        const room = read('rooms.json')[roomId];
        if(!room) return;
        if(room.isDm && !(room.participants || []).includes(me.username) && !isAdmin) return;
        if(room.isClan && !(room.participants || []).includes(me.username) && !isAdmin) return;
        const latest = getLastMessageId(room);
        const requested = Number(payload?.lastMessageId);
        const target = (Number.isFinite(requested) && requested > 0) ? Math.min(requested, latest) : latest;
        const reads = loadReads();
        if(!reads[me.username] || typeof reads[me.username] !== 'object' || Array.isArray(reads[me.username])) reads[me.username] = {};
        const previous = Number(reads[me.username][roomId]) || 0;
        if(target > previous) {
            reads[me.username][roomId] = target;
            write('reads.json', reads);
            emitUnreadCountsToUser(me.username);
        }
    });

    function createMsg(user, font, text, type, room, file = null, replyTo = null) {
        return {
            id: Date.now() + Math.random(), 
            user, userFont: font, text, type, file, 
            time: new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}), 
            roomId: room.id,
            roomOwner: room.owner,
            roomAdmins: room.admins || [],
            replyTo
        };
    }

    socket.on('delete_msg', (d) => {
        if(!me) return;
        const rooms = read('rooms.json'), r = rooms[d.roomId];
        if(r && (r.owner === me.username || isAdmin || (r.admins || []).includes(me.username) || r.isDm)) { // В ЛС любой может удалять (условно)
            r.msgs = r.msgs.filter(m => m.id != d.msgId);
            if(r.pinned && r.pinned.id == d.msgId) r.pinned = null;
            write('rooms.json', rooms); io.to(d.roomId).emit('msg_deleted', d.msgId);
            if(!r.pinned) io.to(d.roomId).emit('update_pin', null);
            emitUnreadCountsToAll();
        }
    });

    socket.on('pin_msg', (d) => {
        if(!me) return;
        const rooms = read('rooms.json'), r = rooms[d.roomId];
        if(r && (r.owner === me.username || isAdmin || (r.admins || []).includes(me.username))) {
            r.pinned = d.msgId ? r.msgs.find(m => m.id == d.msgId) : null;
            write('rooms.json', rooms); io.to(d.roomId).emit('update_pin', r.pinned);
        }
    });

    // --- Users & Admin ---

    socket.on('search_users', (query) => {
        if(!me) return;
        const all = read('users.json');
        const res = all.filter(u => u.username.toLowerCase().includes(query.toLowerCase())).map(u => ({ username: u.username, avatar: u.avatar }));
        socket.emit('search_results', res);
    });

    socket.on('get_other_profile', (username) => {
        if(!me) return;
        if(username === ADMIN_LOGIN) {
            socket.emit('show_other_profile', { username: ADMIN_LOGIN, bio: "Системный администратор", avatar: "", isBanned: false });
            return;
        }
        const users = read('users.json');
        const target = users.find(u => u.username === username);
        if(target) {
            socket.emit('show_other_profile', { 
                username: target.username, 
                bio: target.bio, 
                avatar: target.avatar, 
                font: target.font,
                isBanned: target.banned 
            });
        }
    });

    socket.on('ban_user', (targetName) => {
        if(!isAdmin) return;
        if(targetName === ADMIN_LOGIN) return;
        const users = read('users.json');
        const idx = users.findIndex(u => u.username === targetName);
        if(idx !== -1) {
            users[idx].banned = true;
            write('users.json', users);
            io.emit('alert', `Пользователь ${targetName} был забанен администратором.`);
        }
    });

    // Синхронизация собственных букв-картинок (PUA) между устройствами и пользователями.
    socket.on('save_neo_letters', (payload, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const letters = sanitizeNeoLetters(payload?.letters);
        if(letters.length && JSON.stringify(letters).length > 24_000_000) {
            return reply({ ok: false, error: 'Набор своих букв слишком большой.' });
        }
        const store = read('neo_letters.json');
        const data = (store && typeof store === 'object' && !Array.isArray(store)) ? store : {};
        if(letters.length) data[me.username] = letters;
        else delete data[me.username];
        write('neo_letters.json', data);
        // Автор изменения получает ответ в ack и не должен затирать свои локальные буквы:
        // сервер мог нормализовать старую запись. Остальным клиентам сообщаем обновление.
        socket.broadcast.emit('neo_letters_updated', { username: me.username, letters });
        reply({ ok: true, letters });
    });

    socket.on('get_neo_letters', (payload, ack) => {
        const reply = (data) => { if(typeof ack === 'function') ack(data); };
        if(!me) return reply({ ok: false, error: 'Требуется вход.' });
        const target = String(payload?.username || '');
        const store = read('neo_letters.json');
        const letters = target && Array.isArray(store[target]) ? store[target] : [];
        reply({ ok: true, username: target, letters });
    });

    socket.on('save_font_file', (d) => {
        if(!me || isAdmin) return;
        const name = `pua_${me.username}_${Date.now()}.ttf`, u = read('users.json');
        fs.writeFileSync(path.join(FONTS_DIR, name), Buffer.from(d.file.split(',')[1], 'base64'));
        const idx = u.findIndex(x => x.username === me.username);
        u[idx].font = `/fonts/${name}`; me = u[idx];
        write('users.json', u); emitCurrentAuth(); io.emit('font_update', { user: me.username, font: me.font });
    });

    socket.on('update_profile', (d) => {
        if(!me) return;
        if(isAdmin) return;
        const u = read('users.json'), idx = u.findIndex(x => x.username === me.username);
        u[idx].bio = d.bio || u[idx].bio; u[idx].avatar = d.avatar || u[idx].avatar;
        write('users.json', u); me = u[idx]; emitCurrentAuth();
    });

    // --- Clans ---

    socket.on('get_clans', () => {
        if(!me) return;
        socket.emit('clan_self', getSelfClan(me.username));
        socket.emit('clans_list', getClansSummary());
    });

    // Запросы на вступление в клан (по заявке + доверенность)
    socket.on('get_clan_requests', () => {
        if(!me) return;
        const clans = read('clans.json');
        const current = Object.values(clans).find(c => (c.members || []).includes(me.username));
        if(!current) return socket.emit('clan_requests', []);
        socket.emit('clan_requests', current.joinRequests || []);
    });

    socket.on('request_join_clan', (clanId) => {
        if(!me) return;
        if(isAdmin) return socket.emit('error', 'Админ не может вступать в кланы.');
        if(getSelfClan(me.username)) return socket.emit('error', 'Вы уже состоите в клане.');
        const clans = read('clans.json');
        const c = clans[clanId];
        if(!c) return socket.emit('error', 'Клан не найден.');
        c.members = c.members || [];
        if(c.members.includes(me.username)) return socket.emit('error', 'Вы уже в клане.');
        c.joinRequests = c.joinRequests || [];
        if(c.joinRequests.find(r => r.user === me.username)) return socket.emit('error', 'Заявка уже отправлена.');
        c.joinRequests.push({ user: me.username, time: Date.now() });
        write('clans.json', clans);
        socket.emit('clan_request_ok', { clanId });
        io.emit('clan_requests_update', { clanId });
    });

    socket.on('approve_join_clan', ({ clanId, username }) => {
        if(!me) return;
        const clans = read('clans.json');
        const c = clans[clanId];
        if(!c) return socket.emit('error', 'Клан не найден.');
        c.members = c.members || [];
        if(!c.members.includes(me.username)) return socket.emit('error', 'Недостаточно прав.');
        c.joinRequests = c.joinRequests || [];
        const reqIdx = c.joinRequests.findIndex(r => r.user === username);
        if(reqIdx === -1) return socket.emit('error', 'Заявка не найдена.');

        const users = read('users.json');
        const uidx = users.findIndex(u => u.username === username);
        if(uidx === -1) {
            c.joinRequests.splice(reqIdx, 1);
            write('clans.json', clans);
            return socket.emit('error', 'Пользователь не найден.');
        }
        if(users[uidx].clan && users[uidx].clan !== clanId) return socket.emit('error', 'Пользователь уже в другом клане.');

        if(!c.members.includes(username)) c.members.push(username);
        c.joinRequests.splice(reqIdx, 1);
        write('clans.json', clans);

        users[uidx].clan = clanId;
        write('users.json', users);

        const rooms = read('rooms.json');
        const clanRoomId = 'clanroom_' + clanId;
        if(rooms[clanRoomId]) {
            rooms[clanRoomId].participants = rooms[clanRoomId].participants || [];
            if(!rooms[clanRoomId].participants.includes(username)) rooms[clanRoomId].participants.push(username);
            write('rooms.json', rooms);
        }

        io.emit('clan_refresh', { clanId });
    });

    socket.on('reject_join_clan', ({ clanId, username }) => {
        if(!me) return;
        const clans = read('clans.json');
        const c = clans[clanId];
        if(!c) return socket.emit('error', 'Клан не найден.');
        c.members = c.members || [];
        if(!c.members.includes(me.username)) return socket.emit('error', 'Недостаточно прав.');
        c.joinRequests = c.joinRequests || [];
        const before = c.joinRequests.length;
        c.joinRequests = c.joinRequests.filter(r => r.user !== username);
        if(c.joinRequests.length !== before) write('clans.json', clans);
        io.emit('clan_requests_update', { clanId });
    });

    // Лидерборд кланов — сортировка по количеству участников, затем по сумме балансов участников
    socket.on('get_clan_leaderboard', () => {
        if(!me) return;
        const clans = read('clans.json');
        const users = read('users.json');
        const list = Object.values(clans).map(c => {
            const members = c.members || [];
            const membersCount = members.length;
            const totalBalance = members.reduce((s, m) => {
                const u = users.find(x => x.username === m);
                return s + ((u && Number(u.balance)) || 0);
            }, 0);
            return { id: c.id, name: c.name, tag: c.tag, membersCount, totalBalance };
        });
        list.sort((a,b) => { if(b.membersCount !== a.membersCount) return b.membersCount - a.membersCount; return b.totalBalance - a.totalBalance; });
        socket.emit('clan_leaderboard', list);
    });

    // Подглядеть одно сообщение из чата другого клана за фиксированную плату (не сообщаем целевому клану)
    socket.on('peek_clan_message', ({ clanId, msgId }) => {
        if(!me) return;
        const CLAN_PEEK_PRICE = 780;
        const users = read('users.json');
        const uidx = users.findIndex(u => u.username === me.username);
        if(uidx === -1) return socket.emit('error', 'Пользователь не найден');
        if((users[uidx].balance || 0) < CLAN_PEEK_PRICE) return socket.emit('error', 'Недостаточно ъмънов');

        const clans = read('clans.json');
        if(!clans[clanId]) return socket.emit('error', 'Клан не найден');

        const rooms = read('rooms.json');
        const clanRoomId = 'clanroom_' + clanId;
        const room = rooms[clanRoomId];
        if(!room) return socket.emit('error', 'Чат клана не найден');

        // Находим сообщение: если передали msgId — ищем, иначе берём случайное
        let msg = null;
        if(msgId) msg = (room.msgs || []).find(m => String(m.id) === String(msgId));
        if(!msg) {
            const possible = room.msgs || [];
            if(possible.length === 0) return socket.emit('error', 'В чате нет сообщений');
            msg = possible[Math.floor(Math.random()*possible.length)];
        }

        // Списываем плату
        users[uidx].balance = (users[uidx].balance || 0) - CLAN_PEEK_PRICE;
        write('users.json', users);

        const txs = read('transactions.json');
        txs.push({ id: Date.now(), type: 'peek', by: me.username, clan: clanId, messageId: msg.id, amount: CLAN_PEEK_PRICE, time: new Date().toISOString() });
        write('transactions.json', txs);

        // Возвращаем сообщение только запрашивающему; не уведомляем целевой клан
        socket.emit('peek_result', { ok: true, message: msg });
        io.emit('users_update');
    });

    socket.on('create_clan', (d) => {
        if(!me) return;
        if(isAdmin) return socket.emit('error', 'Админ не может создавать кланы.');
        const name = (d.name || '').trim();
        const tag = (d.tag || '').trim();
        if(!name) return socket.emit('error', 'Введите название клана.');
        const clans = read('clans.json');
        if(getSelfClan(me.username)) return socket.emit('error', 'Сначала выйдите из текущего клана.');
        for(let id in clans) {
            if(clans[id].name.toLowerCase() === name.toLowerCase()) return socket.emit('error', 'Клан с таким названием уже есть.');
            if(tag && clans[id].tag && clans[id].tag.toLowerCase() === tag.toLowerCase()) return socket.emit('error', 'Клан с таким тегом уже есть.');
        }
        const id = 'clan_' + Date.now();
        clans[id] = { id, name, tag, owner: me.username, members: [me.username], joinRequests: [], createdAt: Date.now() };
        write('clans.json', clans);

        // Создаём приватный чат для клана
        const rooms = read('rooms.json');
        const clanRoomId = 'clanroom_' + id;
        rooms[clanRoomId] = {
            id: clanRoomId,
            title: `Клан: ${name}`,
            owner: me.username,
            password: null,
            hasPass: false,
            mode: 'clan',
            msgs: [],
            pinned: null,
            bannedWords: [],
            isDm: false,
            isClan: true,
            clanId: id,
            participants: [me.username],
            admins: []
        };
        write('rooms.json', rooms);
        ensureRoomBaselines(rooms[clanRoomId]);

        // обновляем пользователя
        const users = read('users.json');
        const idx = users.findIndex(u => u.username === me.username);
        if(idx !== -1) {
            users[idx].clan = id;
            write('users.json', users);
            me = users[idx];
        }

        socket.emit('clan_self', getSelfClan(me.username));
        io.emit('clans_list', getClansSummary());
    });

    socket.on('join_clan', (clanId) => {
        if(!me) return;
        return socket.emit('error', 'Вступление в клан только по заявке и доверенности.');
    });

    socket.on('leave_clan', () => {
        if(!me) return;
        const current = getSelfClan(me.username);
        if(!current) return;
        const clans = read('clans.json');
        const c = clans[current.id];
        if(!c) return;
        c.members = (c.members || []).filter(u => u !== me.username);
        if(c.members.length === 0) {
            delete clans[current.id];
        } else {
            if(c.owner === me.username) {
                c.owner = c.members[0]; // передаём владельца первому оставшемуся
            }
        }
        write('clans.json', clans);

        const users = read('users.json');
        const idx = users.findIndex(u => u.username === me.username);
        if(idx !== -1) {
            users[idx].clan = null;
            write('users.json', users);
            me = users[idx];
        }

        // Удаляем участника из приватного чата клана
        const rooms = read('rooms.json');
        const clanRoomId = 'clanroom_' + current.id;
        if(rooms[clanRoomId]) {
            rooms[clanRoomId].participants = (rooms[clanRoomId].participants || []).filter(u => u !== me.username);
            // Если клан удалён (members length === 0), удалим и комнату
            if(!clans[current.id]) delete rooms[clanRoomId];
            write('rooms.json', rooms);
        }

        socket.emit('clan_self', getSelfClan(me.username));
        io.emit('clans_list', getClansSummary());
    });

    // --- Marketplace & Currency ---

    socket.on('get_balance', () => {
        if(!me) return;
        socket.emit('balance', { balance: me.balance || 0 });
    });

    socket.on('list_items', () => {
        const items = read('items.json');
        socket.emit('items_list', items || []);
    });

    socket.on('create_item', (d) => {
        if(!me) return;
        const items = read('items.json');
        const id = 'item_' + Date.now();
        const newItem = { id, owner: me.username, title: (d.title||'').toString(), price: Number(d.price||0), description: d.description || '', createdAt: new Date().toISOString() };
        items.push(newItem); write('items.json', items);
        io.emit('items_list', items);
        socket.emit('create_item_ok', newItem);
    });

    socket.on('buy_item', (itemId) => {
        if(!me) return;
        const items = read('items.json');
        const item = items.find(i => i.id === itemId);
        if(!item) return socket.emit('error', 'Товар не найден');

        const users = read('users.json');
        const buyerIdx = users.findIndex(u => u.username === me.username);
        if(buyerIdx === -1) return socket.emit('error', 'Пользователь не найден');

        const buyer = users[buyerIdx];
        if((buyer.balance || 0) < item.price) return socket.emit('error', 'Недостаточно ъмънов');

        buyer.balance = (buyer.balance || 0) - item.price;
        buyer.inventory = buyer.inventory || [];
        buyer.inventory.push({ itemId: item.id, title: item.title, from: item.owner, purchasedAt: new Date().toISOString() });

        const sellerIdx = users.findIndex(u => u.username === item.owner);
        if(sellerIdx !== -1) users[sellerIdx].balance = (users[sellerIdx].balance || 0) + item.price;

        write('users.json', users);

        const txs = read('transactions.json');
        txs.push({ id: Date.now(), type: 'purchase', itemId: item.id, itemTitle: item.title, from: item.owner, to: buyer.username, amount: item.price, time: new Date().toISOString() });
        write('transactions.json', txs);

        me = users[buyerIdx];
        socket.emit('purchase_ok', { item, balance: me.balance });
        io.emit('users_update');
    });
});

// По умолчанию сервер слушает все сетевые интерфейсы, чтобы к нему могли
// подключаться с других устройств. Порт и адрес можно переопределить через PORT и HOST.
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => console.log(`VOY v5.5.2 Messenger Update running on http://${HOST}:${PORT}`));

// Фоновый таймер для переключения "прокси-слотов" во время комендантского часа.
const updateCurfewTimers = () => {
    const active = isCurfewActive();
    if (active && !curfewTimer && CURFEW_PROXIES.length) {
        curfewTimer = setInterval(() => {
            if (!isCurfewActive()) return;
            curfewProxyIndex = (curfewProxyIndex + 1) % CURFEW_PROXIES.length;
            io.emit('proxy_rotation', {
                active: true,
                proxy: getCurrentCurfewProxy()
            });
        }, CURFEW_PROXY_ROTATION_MS);
    } else if (!active && curfewTimer) {
        clearInterval(curfewTimer);
        curfewTimer = null;
        io.emit('proxy_rotation', { active: false, proxy: null });
    }
};

if (CURFEW_ENABLED) {
    setInterval(updateCurfewTimers, 30 * 1000);
    // начальное состояние
    updateCurfewTimers();
}
