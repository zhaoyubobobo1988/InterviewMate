const fs = require('node:fs/promises');
const { X509Certificate } = require('node:crypto');
const { Pool } = require('undici');

async function loadCampusConnection(file) {
  let source;
  try { source = await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }

  return createCampusConnection(JSON.parse(source));
}

function createCampusConnection(profile) {
  if (typeof profile?.baseUrl !== 'string' || typeof profile.caCertificate !== 'string') {
    throw new Error('校内连接预设需要服务地址和 CA 证书');
  }
  const endpoint = new URL(profile.baseUrl);
  if (endpoint.protocol !== 'https:' || endpoint.pathname !== '/v1' ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('校内连接预设需要以 /v1 结尾的 HTTPS 服务地址');
  }
  const ca = new X509Certificate(profile.caCertificate);
  if (!ca.ca) throw new Error('校内连接预设需要 CA 证书');

  const dispatcher = new Pool(endpoint.origin, { connect: { ca: ca.toString() } });
  return {
    baseUrl: endpoint.href, ca: ca.toString(),
    supportContact: typeof profile.supportContact === 'string' ? profile.supportContact.trim().slice(0, 200) : '',
    updates: profile.updates,
    async fetch(url, options) {
      if (new URL(url).origin !== endpoint.origin) return fetch(url, options);
      try { return await fetch(url, { ...options, dispatcher, redirect: 'error' }); }
      catch (error) {
        const code = error.cause?.code;
        if (['ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'SELF_SIGNED_CERT_IN_CHAIN',
          'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'].includes(code)) {
          throw new Error('校内服务证书校验失败，请检查客户端版本', { cause: error });
        }
        if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) {
          throw new Error('无法连接校内服务，请检查研发中心 VPN 后重试', { cause: error });
        }
        throw error;
      }
    },
  };
}

module.exports = { createCampusConnection, loadCampusConnection };
