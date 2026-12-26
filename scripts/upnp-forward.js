// Поддерживает проброс TCP-порта VOY на роутере через UPnP.
// Запуск: node scripts/upnp-forward.js [--watch]
const fs = require('fs');
const os = require('os');
const path = require('path');

const SERVICE = 'urn:schemas-upnp-org:service:WANIPConnection:1';
const PUBLIC_PORT = Number(process.env.VOY_PUBLIC_PORT || process.env.PORT || 3000);
const INTERNAL_PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.join(__dirname, '..', 'data');
const LOG_FILE = path.join(DATA_DIR, 'upnp.log');
const WATCH = process.argv.includes('--watch');

function log(message) {
    const line = `[${new Date().toLocaleString('ru-RU')}] ${message}`;
    try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.appendFileSync(LOG_FILE, line + '\n');
    } catch (e) {}
    console.log(line);
}

function getLanInfo() {
    const addresses = [];
    for (const list of Object.values(os.networkInterfaces())) {
        for (const item of list || []) {
            if (!item || item.family !== 'IPv4' || item.internal) continue;
            if (item.address.startsWith('169.254.')) continue;
            addresses.push(item);
        }
    }
    const preferred = addresses.find(i => i.address.startsWith('192.168.')) ||
        addresses.find(i => i.address.startsWith('10.')) ||
        addresses.find(i => !i.address.startsWith('172.19.'));
    if (!preferred) throw new Error('Не найден локальный IPv4-адрес Wi-Fi/Ethernet');

    let gateway = process.env.VOY_GATEWAY || '';
    if (!gateway) {
        const bits = Number(String(preferred.cidr || '').split('/')[1] || 24);
        const parts = preferred.address.split('.').map(Number);
        const ipNumber = (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
        const mask = bits === 0 ? 0 : (0xFFFFFFFF << (32 - bits)) >>> 0;
        const gatewayNumber = ((ipNumber & mask) + 1) >>> 0;
        gateway = [24, 16, 8, 0].map(shift => (gatewayNumber >>> shift) & 255).join('.');
    }
    return { address: preferred.address, gateway };
}

async function soap(controlUrl, action, argsXml = '') {
    const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${SERVICE}">${argsXml}</u:${action}></s:Body></s:Envelope>`;
    const response = await fetch(controlUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'text/xml; charset="utf-8"',
            'SOAPAction': `"${SERVICE}#${action}"`
        },
        body,
        signal: AbortSignal.timeout(10000)
    });
    const text = await response.text();
    return { status: response.status, text };
}

async function ensureMapping() {
    const { address, gateway } = getLanInfo();
    const controlUrl = process.env.VOY_UPNP_URL || `http://${gateway}:1900/upnp/control/WANIPConn1`;
    const mappingArgs =
        '<NewRemoteHost></NewRemoteHost>' +
        `<NewExternalPort>${PUBLIC_PORT}</NewExternalPort>` +
        '<NewProtocol>TCP</NewProtocol>' +
        `<NewInternalPort>${INTERNAL_PORT}</NewInternalPort>` +
        `<NewInternalClient>${address}</NewInternalClient>` +
        '<NewEnabled>1</NewEnabled>' +
        '<NewPortMappingDescription>VOY Server</NewPortMappingDescription>' +
        '<NewLeaseDuration>0</NewLeaseDuration>';

    let wasPresent = false;
    const before = await soap(controlUrl, 'GetSpecificPortMappingEntry',
        `<NewRemoteHost></NewRemoteHost><NewExternalPort>${PUBLIC_PORT}</NewExternalPort><NewProtocol>TCP</NewProtocol>`);
    if (before.status === 200 && before.text.includes(`<NewInternalClient>${address}</NewInternalClient>`)) {
        wasPresent = true;
    }

    // Повторный вызов обновляет правило: некоторые роутеры удаляют UPnP-запись
    // через некоторое время, даже если срок аренды равен нулю.
    const added = await soap(controlUrl, 'AddPortMapping', mappingArgs);
    if (added.status !== 200) {
        throw new Error(`UPnP AddPortMapping ${added.status}: ${added.text.slice(0, 300)}`);
    }

    const verify = await soap(controlUrl, 'GetSpecificPortMappingEntry',
        `<NewRemoteHost></NewRemoteHost><NewExternalPort>${PUBLIC_PORT}</NewExternalPort><NewProtocol>TCP</NewProtocol>`);
    if (verify.status !== 200 ||
        !verify.text.includes(`<NewInternalClient>${address}</NewInternalClient>`) ||
        !verify.text.includes(`<NewInternalPort>${INTERNAL_PORT}</NewInternalPort>`)) {
        throw new Error('UPnP-правило не подтвердилось после добавления');
    }

    const external = await soap(controlUrl, 'GetExternalIPAddress');
    const externalIp = (external.text.match(/<NewExternalIPAddress>([^<]+)<\/NewExternalIPAddress>/) || [])[1] || '';
    return { address, gateway, wasPresent, externalIp };
}

async function runOnce() {
    try {
        const result = await ensureMapping();
        console.log(`UPnP OK: ${result.externalIp}:${PUBLIC_PORT} -> ${result.address}:${INTERNAL_PORT} через ${result.gateway}` +
            (result.wasPresent ? ' (правило обновлено)' : ' (правило восстановлено)'));
        return true;
    } catch (e) {
        console.error('UPnP ошибка: ' + e.message);
        return false;
    }
}

(async () => {
    if (!WATCH) {
        process.exit(await runOnce() ? 0 : 1);
    }
    let lastOk = null;
    let lastLogAt = 0;
    while (true) {
        let ok = false;
        let result = null;
        try {
            result = await ensureMapping();
            ok = true;
        } catch (e) {
            const now = Date.now();
            if (lastOk !== false || now - lastLogAt > 60000) {
                log('UPnP ошибка: ' + e.message);
                lastLogAt = now;
            }
            lastOk = false;
        }
        if (ok) {
            const now = Date.now();
            if (lastOk !== true || !result.wasPresent || now - lastLogAt > 10 * 60 * 1000) {
                log(`UPnP OK: ${result.externalIp}:${PUBLIC_PORT} -> ${result.address}:${INTERNAL_PORT}` +
                    (result.wasPresent ? '' : ' (правило восстановлено)'));
                lastLogAt = now;
            }
            lastOk = true;
        }
        await new Promise(resolve => setTimeout(resolve, 20000));
    }
})();
