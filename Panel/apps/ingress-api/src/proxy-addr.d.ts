declare module "proxy-addr" {
  import type { IncomingMessage } from "node:http";

  type Trust = (addr: string, index: number) => boolean;

  interface ProxyAddr {
    (req: IncomingMessage, trust: Trust): string;
    compile(value: string | string[]): Trust;
  }

  const proxyaddr: ProxyAddr;
  export default proxyaddr;
}
