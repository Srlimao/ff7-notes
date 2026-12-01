const os = require('os');
const QRCode = require('qrcode');

function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;
      addresses.push({ interface: name, address: entry.address });
    }
  }
  return addresses;
}

function getAccessUrls(port) {
  const lanList = getLanAddresses();
  const lanUrls = lanList.map((item) => ({
    interface: item.interface,
    address: item.address,
    url: `http://${item.address}:${port}`,
  }));
  return {
    localUrl: `http://localhost:${port}`,
    primaryLanUrl: lanUrls.length > 0 ? lanUrls[0].url : null,
    lanUrls,
  };
}

async function buildQrPayload(port, overrideUrl) {
  const info = getAccessUrls(port);
  const targetUrl = (overrideUrl && overrideUrl.trim()) || info.primaryLanUrl || info.localUrl;
  const svg = await QRCode.toString(targetUrl, {
    type: 'svg',
    margin: 1,
    width: 220,
    color: {
      dark: '#f5f5f5',
      light: '#0a0a0a',
    },
  });
  return {
    ...info,
    targetUrl,
    svg,
  };
}

module.exports = {
  getLanAddresses,
  getAccessUrls,
  buildQrPayload,
};
