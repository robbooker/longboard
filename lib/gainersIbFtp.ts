// #664 Gainers Table: Interactive Brokers' public short stock file, downloaded by the server job. The
// desktop program runs the system's curl for this (scripts/gainers-lookup/ib.mjs, ftpGet); a server
// function has no curl to count on, so this is the same download over Node's own sockets: anonymous
// FTP (IB's public user "shortstock", empty password), binary, passive mode, one file, then goodbye.
// It only ever reads: the commands sent are USER, PASS, TYPE, EPSV/PASV, RETR and QUIT.
import { connect, type Socket } from "node:net";
import { IB_HOST } from "../scripts/gainers-lookup/ib.mjs";

const MAX_BYTES = 16 * 1024 * 1024;
const FILE_NAME = /^[a-z]+\.txt(?:\.md5)?$/;

type FtpOptions = { timeout?: number; host?: string; port?: number; user?: string; maxBytes?: number };

/** One file from IB's FTP server, as a Buffer (the shape ib.mjs's reader takes). `timeout` is in seconds. */
export function ftpGetNode(name: string, { timeout = 60, host = IB_HOST, port = 21, user = "shortstock", maxBytes = MAX_BYTES }: FtpOptions = {}): Promise<Buffer> {
  if (!FILE_NAME.test(name)) return Promise.reject(new Error("bad IB file name"));
  return new Promise<Buffer>((resolve, reject) => {
    const sockets: Socket[] = [];
    let settled = false;
    const finish = (error: Error | null, file?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const socket of sockets) socket.destroy();
      if (error) reject(new Error(`IB download of ${name} failed: ${error.message}`));
      else resolve(file as Buffer);
    };
    const timer = setTimeout(() => finish(new Error("timed out")), timeout * 1000);

    const control = connect({ host, port });
    sockets.push(control);
    control.setEncoding("latin1");
    let text = "";
    let waiting: ((reply: { code: number; line: string }) => void) | null = null;
    const replies: { code: number; line: string }[] = [];
    let multi = "";
    control.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > 65_536) return finish(new Error("the server said too much"));
      for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n")) {
        const line = text.slice(0, at).replace(/\r$/, "");
        text = text.slice(at + 1);
        // A reply ends at "123 text"; "123-text" opens one that runs to the next "123 " line.
        const end = /^(\d{3}) /.exec(line);
        if (multi) {
          if (end && end[1] === multi) multi = "";
          else continue;
        } else if (/^\d{3}-/.test(line)) {
          multi = line.slice(0, 3);
          continue;
        }
        if (!end) continue;
        const reply = { code: Number(end[1]), line };
        if (waiting) {
          const give = waiting;
          waiting = null;
          give(reply);
        } else replies.push(reply);
      }
    });
    control.on("error", (error) => finish(new Error(error.message)));
    control.on("close", () => finish(new Error("the connection closed early")));
    const reply = () =>
      new Promise<{ code: number; line: string }>((give) => {
        const ready = replies.shift();
        if (ready) give(ready);
        else waiting = give;
      });
    const send = (command: string) => {
      control.write(`${command}\r\n`);
      return reply();
    };
    const expect = (got: { code: number; line: string }, ...codes: number[]) => {
      if (!codes.includes(got.code)) throw new Error(`the server answered ${got.code}`);
      return got;
    };

    (async () => {
      expect(await reply(), 220);
      const hello = expect(await send(`USER ${user}`), 230, 331);
      if (hello.code === 331) expect(await send("PASS "), 230, 202);
      expect(await send("TYPE I"), 200);
      // The data connection always goes to the host we already talk to, whatever address the server names.
      let dataPort = 0;
      const extended = await send("EPSV");
      if (extended.code === 229) dataPort = Number(/\(\|\|\|(\d{1,5})\|\)/.exec(extended.line)?.[1] ?? 0);
      else {
        const passive = expect(await send("PASV"), 227);
        const parts = /(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3}),(\d{1,3})/.exec(passive.line);
        dataPort = parts ? Number(parts[5]) * 256 + Number(parts[6]) : 0;
      }
      if (!Number.isInteger(dataPort) || dataPort < 1 || dataPort > 65_535) throw new Error("no passive port");
      const chunks: Buffer[] = [];
      let size = 0;
      const data = connect({ host: control.remoteAddress ?? host, port: dataPort });
      sockets.push(data);
      const done = new Promise<void>((ok, bad) => {
        data.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) bad(new Error("the file is too big"));
          else chunks.push(chunk);
        });
        data.on("error", (error) => bad(new Error(error.message)));
        data.on("end", () => ok());
      });
      done.catch(() => {});
      expect(await send(`RETR ${name}`), 125, 150);
      await done;
      expect(await reply(), 226, 250);
      // Goodbye, then the connection closes by itself (or is dropped two seconds on).
      control.removeAllListeners("close");
      sockets.splice(sockets.indexOf(control), 1);
      control.end("QUIT\r\n");
      setTimeout(() => control.destroy(), 2_000).unref();
      finish(null, Buffer.concat(chunks));
    })().catch((error: Error) => finish(error));
  });
}
