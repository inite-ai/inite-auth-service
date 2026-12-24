import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

/**
 * A mailbox for the suite: a minimal SMTP server the app delivers to like any
 * relay, and an HTTP endpoint the tests read it through. The app is booted
 * with SMTP_HOST/SMTP_PORT pointing here, so the mail path under test is the
 * real one (templates, nodemailer, the wire), and no test has to read a
 * verification token out of the database.
 */
export interface SinkMessage {
  to: string[];
  /** The message as sent, quoted-printable soft breaks and `=3D` undone. */
  body: string;
}

const messages: SinkMessage[] = [];

function decode(raw: string): string {
  return raw
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function session(socket: Socket): void {
  let buffer = '';
  let inData = false;
  let to: string[] = [];
  const say = (line: string) => socket.write(`${line}\r\n`);
  say('220 e2e-sink ESMTP');

  const command = (line: string): void => {
    const verb = line.slice(0, 4).toUpperCase();
    if (verb === 'EHLO' || verb === 'HELO') {
      socket.write('250-e2e-sink\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n');
    } else if (verb === 'AUTH') {
      // Any credentials: the sink listens on loopback for one test run.
      say('235 ok');
    } else if (verb === 'RCPT') {
      to.push((/<([^>]+)>/.exec(line)?.[1] ?? '').toLowerCase());
      say('250 ok');
    } else if (verb === 'DATA') {
      inData = true;
      say('354 go');
    } else if (verb === 'QUIT') {
      say('221 bye');
      socket.end();
    } else {
      say('250 ok');
    }
  };
  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    for (;;) {
      if (inData) {
        const end = buffer.indexOf('\r\n.\r\n');
        if (end === -1) return;
        messages.push({ to, body: decode(buffer.slice(0, end)) });
        buffer = buffer.slice(end + 5);
        inData = false;
        to = [];
        say('250 queued');
        continue;
      }
      const eol = buffer.indexOf('\r\n');
      if (eol === -1) return;
      const line = buffer.slice(0, eol);
      buffer = buffer.slice(eol + 2);
      command(line);
    }
  });
  socket.on('error', () => undefined);
}

export interface MailSink {
  smtpPort: number;
  httpUrl: string;
  close(): void;
}

function listen(server: Server | HttpServer): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

export async function startMailSink(): Promise<MailSink> {
  const smtp = createServer(session);
  const http = createHttpServer((req, res) => {
    const to = new URL(req.url ?? '/', 'http://sink').searchParams.get('to')?.toLowerCase();
    const found = messages.filter((m) => !to || m.to.includes(to));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(found));
  });
  const [smtpPort, httpPort] = await Promise.all([listen(smtp), listen(http)]);
  return {
    smtpPort,
    httpUrl: `http://127.0.0.1:${httpPort}`,
    close: () => {
      smtp.close();
      http.close();
    },
  };
}
