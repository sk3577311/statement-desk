// Usage: npm run check:mail [-- yourdomain.in]   (defaults to the host of APP_URL)
// Checks the DNS records inbox providers use to decide whether your reminder emails are real.
const dns = require('node:dns/promises');
const domain = process.argv[2] || (process.env.APP_URL ? new URL(process.env.APP_URL).hostname : 'statementdesk.in');
const txt = async n => (await dns.resolveTxt(n).catch(() => [])).map(r => r.join(''));
const cname = async n => (await dns.resolveCname(n).catch(() => []));
(async () => {
  // Resend and Brevo publish SPF on a send./bounce subdomain, which still aligns with your domain.
  const spf = [...await txt(domain), ...await txt('send.' + domain)].find(t => t.startsWith('v=spf1'));
  const dmarc = (await txt('_dmarc.' + domain)).find(t => t.startsWith('v=DMARC1'));
  const dkim = [];
  for (const s of ['brevo1', 'brevo2', 'resend', 'mail', 'default', 's1', 's2', 'google'])
    if ((await cname(`${s}._domainkey.${domain}`)).length || (await txt(`${s}._domainkey.${domain}`)).length) dkim.push(s);
  const rows = [['SPF', spf], ['DKIM', dkim.length && dkim.join(', ')], ['DMARC', dmarc]];
  if (dmarc && /p=none/.test(dmarc)) console.log('Note: DMARC is p=none (monitor only). After a few clean weeks, tighten to p=quarantine and add rua=mailto:you@yourdomain.\n');
  for (const [k, v] of rows) console.log(`${v ? 'OK     ' : 'MISSING'} ${k.padEnd(5)} ${v || ''}`);
  console.log(rows.every(r => r[1]) ? `\n${domain}: mail authentication looks complete.` : `\n${domain}: add the missing records (see DEPLOY.md, "Email that reaches the inbox").`);
  process.exit(rows.every(r => r[1]) ? 0 : 1);
})();
