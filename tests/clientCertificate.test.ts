import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserWindow as ElectronBrowserWindow, Certificate, Event, WebContents } from 'electron';
import { BrowserWindow, WebContentsView, dialog, stub } from './electronStub';
import {
  CERTS_PER_DIALOG,
  CLIENT_CERT_DECLINE_COOLDOWN_MS,
  MAX_DECLINES_BEFORE_COOLDOWN,
  createClientCertificateHandler,
} from '../src/main/clientCertificate';

function makeCert(
  id: number,
  overrides: Partial<Certificate> = {}
): Certificate {
  return {
    data: `-----BEGIN CERTIFICATE-----\nCERT-${id}\n-----END CERTIFICATE-----`,
    fingerprint: `sha256/CERT-${id}`,
    issuer: {
      commonName: `Issuer CA ${id}`,
      country: 'TR',
      locality: 'Istanbul',
      organizations: [`Issuer Org ${id}`],
      organizationUnits: [],
      state: '',
    },
    issuerCert: null as unknown as Certificate,
    issuerName: `Issuer CA ${id}`,
    serialNumber: `0${id}`,
    subject: {
      commonName: `User ${id}`,
      country: 'TR',
      locality: 'Istanbul',
      organizations: [`Org ${id}`],
      organizationUnits: [],
      state: '',
    },
    subjectName: `User ${id}`,
    // 2028-06-15T00:00:00Z
    validExpiry: 1_844_640_000,
    validStart: 1_700_000_000,
    ...overrides,
  };
}

function makeEvent(): { event: Event; prevented: () => boolean } {
  let prevented = false;
  return {
    event: { preventDefault: () => void (prevented = true) } as unknown as Event,
    prevented: () => prevented,
  };
}

function invokeHandler(
  handler: ReturnType<typeof createClientCertificateHandler>,
  wc: WebContents | null,
  url: string,
  certs: Certificate[]
): {
  prevented: () => boolean;
  calls: () => number;
  done: Promise<Certificate | undefined>;
} {
  const ev = makeEvent();
  let calls = 0;
  let resolveDone!: (cert: Certificate | undefined) => void;
  const done = new Promise<Certificate | undefined>((resolve) => {
    resolveDone = resolve;
  });
  handler(ev.event, wc, url, certs, (cert?: Certificate) => {
    calls++;
    resolveDone(cert);
  });
  return { prevented: ev.prevented, calls: () => calls, done };
}

function makeView(partition: string, pageUrl: string): WebContentsView {
  const view = new WebContentsView({ webPreferences: { partition } });
  view.webContents.url = pageUrl;
  return view;
}

describe('clientCertificate', () => {
  let mainWin: BrowserWindow;
  const getMainWin = (): ElectronBrowserWindow => mainWin as unknown as ElectronBrowserWindow;

  beforeEach(() => {
    stub.reset();
    mainWin = new BrowserWindow();
  });

  it('accepts Electron host:port (stripping :443), sends none by default/Esc, and warns that decline lasts until restart', async () => {
    const handler = createClientCertificateHandler(getMainWin);
    const view = makeView('persist:ws-1', 'https://client.badssl.com/');
    const cert = makeCert(1);

    // No dialogAnswer queued -> stub falls back to cancelId (Esc / close)
    const req = invokeHandler(
      handler,
      view.webContents as unknown as WebContents,
      'client.badssl.com:443',
      [cert]
    );
    const chosen = await req.done;

    assert.equal(req.prevented(), true);
    assert.equal(req.calls(), 1);
    assert.equal(chosen, undefined);
    assert.equal(stub.dialogs.length, 1);

    const dlg = stub.dialogs[0];
    assert.equal(dlg.parent, mainWin);
    assert.equal(dlg.defaultId, 0);
    assert.equal(dlg.cancelId, 0);
    assert.equal(dlg.noLink, true);
    assert.equal(dlg.buttons?.[0], 'Sertifika gönderme');
    assert.match(dlg.message ?? '', /client\.badssl\.com/);
    assert.equal((dlg.message ?? '').includes(':443'), false);
    assert.equal((dlg.message ?? '').includes('sayfasının içinde'), false);
    assert.match(dlg.detail ?? '', /adınızı veya kimliğinizi/);
    assert.match(dlg.detail ?? '', /diske kaydetmez/);
    assert.match(dlg.detail ?? '', /yeniden başlatılana kadar/);
    assert.match(dlg.detail ?? '', /User 1/);
    assert.match(dlg.detail ?? '', /Issuer CA 1/);
    assert.match(dlg.detail ?? '', /15\.06\.2028/);
  });

  it('opens a dialog for IPv4 host:port (127.0.0.1:8443) and keeps non-default ports', async () => {
    const handler = createClientCertificateHandler(getMainWin);
    const view = makeView('persist:ws-1', 'https://127.0.0.1:8443/secure');
    const cert = makeCert(1);

    stub.dialogAnswers = [1];
    const req = invokeHandler(
      handler,
      view.webContents as unknown as WebContents,
      '127.0.0.1:8443',
      [cert]
    );
    const chosen = await req.done;

    assert.equal(chosen, cert);
    assert.equal(stub.dialogs.length, 1);
    assert.match(stub.dialogs[0].message ?? '', /127\.0\.0\.1:8443/);
    assert.equal((stub.dialogs[0].message ?? '').includes('sayfasının içinde'), false);
  });

  it('sends the user-chosen certificate and parents popup dialogs to the popup window', async () => {
    const handler = createClientCertificateHandler(getMainWin);
    const popupWin = new BrowserWindow();
    popupWin.webContents.url = 'https://sso.example/login';
    const certs = [makeCert(1), makeCert(2)];

    stub.dialogAnswers = [2]; // pick cert #2
    const req = invokeHandler(
      handler,
      popupWin.webContents as unknown as WebContents,
      'sso.example:443',
      certs
    );
    const chosen = await req.done;

    assert.equal(req.prevented(), true);
    assert.equal(req.calls(), 1);
    assert.equal(chosen, certs[1]);
    assert.equal(stub.dialogs.length, 1);
    assert.equal(stub.dialogs[0].parent, popupWin);
  });

  it('sends none without a dialog for null webContents, shell, empty list, destroyed page, or unparsable/non-https host', async () => {
    const handler = createClientCertificateHandler(getMainWin);
    const view = makeView('persist:ws-1', 'https://client.badssl.com/');
    const cert = makeCert(1);

    const destroyedView = makeView('persist:ws-1', 'https://client.badssl.com/');
    destroyedView.webContents.destroyed = true;

    const cases = [
      invokeHandler(handler, null, 'client.badssl.com:443', [cert]),
      invokeHandler(handler, mainWin.webContents as unknown as WebContents, 'client.badssl.com:443', [cert]),
      invokeHandler(handler, view.webContents as unknown as WebContents, 'client.badssl.com:443', []),
      invokeHandler(handler, destroyedView.webContents as unknown as WebContents, 'client.badssl.com:443', [cert]),
      invokeHandler(handler, view.webContents as unknown as WebContents, 'http://client.badssl.com/', [cert]),
      invokeHandler(handler, view.webContents as unknown as WebContents, 'bad host:notaport', [cert]),
      invokeHandler(handler, view.webContents as unknown as WebContents, 'evil.example/path', [cert]),
    ];

    const results = await Promise.all(cases.map((c) => c.done));
    for (let i = 0; i < cases.length; i++) {
      assert.equal(cases[i].prevented(), true, `case ${i} must preventDefault`);
      assert.equal(cases[i].calls(), 1, `case ${i} must call callback once`);
      assert.equal(results[i], undefined, `case ${i} must send no certificate`);
    }
    assert.equal(stub.dialogs.length, 0);
  });

  it('names both requesting host and surrounding page host for embedded requests', async () => {
    const handler = createClientCertificateHandler(getMainWin);
    const view = makeView('persist:ws-1', 'https://portal.example/dashboard');
    const cert = makeCert(1);

    const req = invokeHandler(
      handler,
      view.webContents as unknown as WebContents,
      'auth.partner.example:443',
      [cert]
    );
    await req.done;

    assert.equal(stub.dialogs.length, 1);
    const msg = stub.dialogs[0].message ?? '';
    assert.match(msg, /auth\.partner\.example/);
    assert.match(msg, /portal\.example/);
    assert.equal(msg.includes(':443'), false);
  });

  it('preserves the real domain of long hosts and sanitizes/shortens certificate names', async () => {
    const handler = createClientCertificateHandler(getMainWin);
    const longHost = 'very-long-login-subdomain-prefix.real-bank.example';
    const view = makeView('persist:ws-1', `https://${longHost}/`);
    const nastySubject = `Alice\r\nFakeLine\u202e\t${'X'.repeat(120)}`;
    const nastyIssuer = `Corp\u0000\u001bCA\n${'Y'.repeat(120)}`;
    const cert = makeCert(1, { subjectName: nastySubject, issuerName: nastyIssuer });

    const req = invokeHandler(
      handler,
      view.webContents as unknown as WebContents,
      `${longHost}:443`,
      [cert]
    );
    await req.done;

    assert.equal(stub.dialogs.length, 1);
    const dlg = stub.dialogs[0];
    assert.match(dlg.message ?? '', /….*real-bank\.example/);
    assert.equal((dlg.message ?? '').includes('very-long-login'), false);

    const detail = dlg.detail ?? '';
    assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f\u202e]/.test(detail), false);
    assert.equal(detail.includes('Alice FakeLine'), true);
    assert.equal(detail.includes('X'.repeat(90)), false);
    assert.equal(detail.includes('Y'.repeat(90)), false);

    const certBtn = dlg.buttons?.[1] ?? '';
    assert.ok(certBtn.length <= 45, `button label should stay short, got ${certBtn.length}`);
    assert.equal(certBtn.includes('\n'), false);
    assert.equal(certBtn.includes('\u202e'), false);
  });

  it('paginates when more than 4 certificates exist and lets the user cycle groups', async () => {
    const handler = createClientCertificateHandler(getMainWin);
    const view = makeView('persist:ws-1', 'https://certs.example/');
    const certs = Array.from({ length: 6 }, (_, i) => makeCert(i + 1));

    // Page 1 (1..4): click "Diğerleri…" (button 5) -> Page 2 (5..6): click "Diğerleri…" (button 3) -> Page 1: pick cert #2 (button 2)
    stub.dialogAnswers = [CERTS_PER_DIALOG + 1, 3, 2];
    const req1 = invokeHandler(
      handler,
      view.webContents as unknown as WebContents,
      'certs.example:443',
      certs
    );
    const chosen1 = await req1.done;

    assert.equal(chosen1, certs[1]);
    assert.equal(stub.dialogs.length, 3);
    assert.equal(stub.dialogs[0].buttons?.length, 1 + CERTS_PER_DIALOG + 1);
    assert.equal(stub.dialogs[0].buttons?.at(-1), 'Diğerleri…');
    assert.equal(stub.dialogs[1].buttons?.length, 1 + 2 + 1);
    assert.equal(stub.dialogs[1].buttons?.at(-1), 'Diğerleri…');

    // Also verify selecting a certificate on the second page (cert #5)
    stub.dialogAnswers = [CERTS_PER_DIALOG + 1, 1];
    const req2 = invokeHandler(
      handler,
      view.webContents as unknown as WebContents,
      'certs.example:443',
      certs
    );
    const chosen2 = await req2.done;
    assert.equal(chosen2, certs[4]);
  });

  it('shares one open dialog for concurrent requests of the same session + host using fingerprint', async (t) => {
    let releaseDialog!: (response: number) => void;
    let dialogCalls = 0;
    const mock = t.mock.method(dialog, 'showMessageBox', () => {
      dialogCalls++;
      return new Promise<{ response: number }>((resolve) => {
        releaseDialog = (response) => resolve({ response });
      });
    });

    try {
      const handler = createClientCertificateHandler(getMainWin);
      const view1 = makeView('persist:ws-1', 'https://api.example/');
      const view2 = makeView('persist:ws-1', 'https://api.example/');
      const view3 = makeView('persist:ws-1', 'https://api.example/');

      const list1 = [makeCert(1), makeCert(2)];
      // Distinct object instances with matching fingerprints in reversed order
      const list2 = [makeCert(2), makeCert(1)];
      // Missing the selected fingerprint -> must receive undefined
      const list3 = [makeCert(1)];

      const r1 = invokeHandler(handler, view1.webContents as unknown as WebContents, 'api.example:443', list1);
      const r2 = invokeHandler(handler, view2.webContents as unknown as WebContents, 'api.example:443', list2);
      const r3 = invokeHandler(handler, view3.webContents as unknown as WebContents, 'api.example:443', list3);

      assert.equal(dialogCalls, 1);
      releaseDialog(2); // pick cert #2 from list1 (fingerprint sha256/CERT-2)

      const [c1, c2, c3] = await Promise.all([r1.done, r2.done, r3.done]);
      assert.equal(c1, list1[1]);
      assert.equal(c2, list2[0]); // entry from r2's own list
      assert.notEqual(c2, list1[1]);
      assert.equal(c3, undefined);
      assert.equal(dialogCalls, 1);
    } finally {
      mock.mock.restore();
    }
  });

  it('queues another host or session while a dialog is open', async (t) => {
    const releases: Array<(response: number) => void> = [];
    const seenMessages: string[] = [];
    const mock = t.mock.method(dialog, 'showMessageBox', (_win: unknown, opts: { message?: string }) => {
      seenMessages.push(opts.message ?? '');
      return new Promise<{ response: number }>((resolve) => {
        releases.push((response) => resolve({ response }));
      });
    });

    try {
      const handler = createClientCertificateHandler(getMainWin);
      const viewWs1 = makeView('persist:ws-1', 'https://a.example/');
      const viewWs2 = makeView('persist:ws-2', 'https://a.example/');
      const certA = makeCert(1);
      const certB = makeCert(2);

      const r1 = invokeHandler(handler, viewWs1.webContents as unknown as WebContents, 'a.example:443', [certA]);
      const r2 = invokeHandler(handler, viewWs1.webContents as unknown as WebContents, 'b.example:443', [certB]);
      const r3 = invokeHandler(handler, viewWs2.webContents as unknown as WebContents, 'a.example:443', [certA]);

      // Only the first dialog is open so far
      assert.equal(releases.length, 1);
      assert.match(seenMessages[0], /a\.example/);

      releases[0](1); // select certA for ws-1 a.example
      assert.equal(await r1.done, certA);

      // Next queued dialog (b.example) opens only after the first closes
      await new Promise((r) => setImmediate(r));
      assert.equal(releases.length, 2);
      assert.match(seenMessages[1], /b\.example/);

      releases[1](1); // select certB for ws-1 b.example
      assert.equal(await r2.done, certB);

      // Third queued dialog (different session ws-2 on a.example) opens last
      await new Promise((r) => setImmediate(r));
      assert.equal(releases.length, 3);
      releases[2](1);
      assert.equal(await r3.done, certA);
    } finally {
      mock.mock.restore();
    }
  });

  it('allows 3 declines on a page before silencing further hosts (including queued ones) for 60 s', async (t) => {
    assert.equal(MAX_DECLINES_BEFORE_COOLDOWN, 3);
    let now = 10_000;
    const releases: Array<(response: number) => void> = [];
    let dialogCalls = 0;
    const mock = t.mock.method(dialog, 'showMessageBox', () => {
      dialogCalls++;
      return new Promise<{ response: number }>((resolve) => {
        releases.push((response) => resolve({ response }));
      });
    });

    try {
      const handler = createClientCertificateHandler(getMainWin, { now: () => now });
      const view1 = makeView('persist:ws-1', 'https://portal.example/');
      const view2 = makeView('persist:ws-1', 'https://other.example/');
      const cert = makeCert(1);

      // Decline #1 on host A (two concurrent requests sharing one dialog still count as 1 decline)
      const r1a = invokeHandler(handler, view1.webContents as unknown as WebContents, 'a.example:443', [cert]);
      const r1b = invokeHandler(handler, view1.webContents as unknown as WebContents, 'a.example:443', [cert]);
      assert.equal(dialogCalls, 1);
      releases.shift()!(0);
      assert.equal(await r1a.done, undefined);
      assert.equal(await r1b.done, undefined);

      // Host B on the same page MUST still open a dialog (decline #2)
      const r2 = invokeHandler(handler, view1.webContents as unknown as WebContents, 'b.example:443', [cert]);
      assert.equal(dialogCalls, 2);
      releases.shift()!(0);
      assert.equal(await r2.done, undefined);

      // Host C opens dialog (decline #3), while Host D is queued on the same page
      const r3 = invokeHandler(handler, view1.webContents as unknown as WebContents, 'c.example:443', [cert]);
      const r4Queued = invokeHandler(handler, view1.webContents as unknown as WebContents, 'd.example:443', [cert]);
      await new Promise((r) => setImmediate(r));
      assert.equal(dialogCalls, 3);
      releases.shift()!(0);
      assert.equal(await r3.done, undefined);
      // 4th host (queued) is now silenced without a dialog
      assert.equal(await r4Queued.done, undefined);
      assert.equal(dialogCalls, 3);

      // Another host within 60 s is also silenced without a dialog
      now += CLIENT_CERT_DECLINE_COOLDOWN_MS - 1;
      const r5 = invokeHandler(handler, view1.webContents as unknown as WebContents, 'e.example:443', [cert]);
      assert.equal(await r5.done, undefined);
      assert.equal(dialogCalls, 3);

      // A different page is NOT affected by view1's cooldown
      const rOther = invokeHandler(handler, view2.webContents as unknown as WebContents, 'other.example:443', [cert]);
      await new Promise((r) => setImmediate(r));
      assert.equal(dialogCalls, 4);
      releases.shift()!(1);
      assert.equal(await rOther.done, cert);

      // Once 60 s have passed, view1 can prompt again
      now += 1;
      const r6 = invokeHandler(handler, view1.webContents as unknown as WebContents, 'f.example:443', [cert]);
      await new Promise((r) => setImmediate(r));
      assert.equal(dialogCalls, 5);
      releases.shift()!(1);
      assert.equal(await r6.done, cert);
    } finally {
      mock.mock.restore();
    }
  });

  it('sends no certificate and calls callback once when the dialog throws', async (t) => {
    const mock = t.mock.method(dialog, 'showMessageBox', async () => {
      throw new Error('dialog failed');
    });

    try {
      const handler = createClientCertificateHandler(getMainWin);
      const view = makeView('persist:ws-1', 'https://broken.example/');
      const req = invokeHandler(
        handler,
        view.webContents as unknown as WebContents,
        'broken.example:443',
        [makeCert(1)]
      );
      const chosen = await req.done;
      assert.equal(req.prevented(), true);
      assert.equal(req.calls(), 1);
      assert.equal(chosen, undefined);
    } finally {
      mock.mock.restore();
    }
  });

  it('answers with none once if the page is destroyed while waiting or during a dialog, or if the parent window is gone', async (t) => {
    let releaseFirst!: (response: number) => void;
    let dialogCalls = 0;
    const mock = t.mock.method(dialog, 'showMessageBox', () => {
      dialogCalls++;
      return new Promise<{ response: number }>((resolve) => {
        releaseFirst = (response) => resolve({ response });
      });
    });

    try {
      const handler = createClientCertificateHandler(getMainWin);
      const view1 = makeView('persist:ws-1', 'https://open.example/');
      const view2 = makeView('persist:ws-1', 'https://queued.example/');
      const cert = makeCert(1);

      const r1 = invokeHandler(handler, view1.webContents as unknown as WebContents, 'open.example:443', [cert]);
      const r2 = invokeHandler(handler, view2.webContents as unknown as WebContents, 'queued.example:443', [cert]);

      // Destroy both pages while the first dialog is still open
      view1.webContents.close();
      view2.webContents.close();

      assert.equal(await r1.done, undefined);
      assert.equal(await r2.done, undefined);

      // Even if the native dialog later resolves with a cert button, callbacks must not fire twice
      releaseFirst(1);
      await new Promise((r) => setImmediate(r));
      assert.equal(r1.calls(), 1);
      assert.equal(r2.calls(), 1);
      assert.equal(dialogCalls, 1);

      // Destroyed mainWindow with no popup window -> sends none without opening a dialog
      mainWin.destroyed = true;
      const view3 = makeView('persist:ws-1', 'https://nowin.example/');
      const r3 = invokeHandler(handler, view3.webContents as unknown as WebContents, 'nowin.example:443', [cert]);
      assert.equal(await r3.done, undefined);
      assert.equal(r3.calls(), 1);
      assert.equal(dialogCalls, 1);
    } finally {
      mock.mock.restore();
    }
  });
});
