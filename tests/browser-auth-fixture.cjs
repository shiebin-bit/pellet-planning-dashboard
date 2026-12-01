// Test-side client login, never an application authentication bypass.
const base = process.env.BROWSER_BASE_URL;
if (!base || process.env.BROWSER_ALLOW_REPLACE !== '1' || !process.env.TEST_DATABASE_URL || !['localhost','127.0.0.1'].includes(new URL(base).hostname) || ['', '80','8080'].includes(new URL(base).port)) throw Error('Authentication fixture requires a disposable browser test server.');
const rawFetch = globalThis.fetch;
let login;
async function session() {
  return login ??= (async () => {
    const response = await rawFetch(base + '/api/auth/login', { method:'POST', headers:{Origin:base,'Content-Type':'application/json'}, body:JSON.stringify({username:'integration-admin',password:'Fictional-integration-only-42'}) });
    if (!response.ok) throw Error('Fictional browser admin login failed: ' + response.status);
    const body = await response.json(), cookie = response.headers.get('set-cookie').split(';')[0];
    return {cookie, user:body.user};
  })();
}
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin !== base) return rawFetch(input, init);
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value,key) => headers.set(key,value));
  if (!headers.has('Cookie')) headers.set('Cookie',(await session()).cookie);
  return rawFetch(input,{...init,headers});
};
const { chromium } = require('playwright');
const launch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
  const browser = await launch(...args);
  const auth = await session(), value = auth.cookie.slice(auth.cookie.indexOf('=')+1);
  const storageState = {cookies:[{name:'millplan_session',value,domain:new URL(base).hostname,path:'/',expires:-1,httpOnly:true,secure:false,sameSite:'Strict'}],origins:[]};
  async function prepare(context) {
    await context.addInitScript(id => { if (location.protocol !== 'file:') localStorage.setItem('millplan.auth.owner',id); },auth.user.id);
    return context;
  }
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (options={}) => prepare(await newContext({storageState,...options}));
  browser.newPage = async (options={}) => {
    const context = await browser.newContext(options);
    return context.newPage();
  };
  return browser;
};
