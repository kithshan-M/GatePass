import { io, type Socket } from 'socket.io-client';

/** One connection per tab, shared by every component that watches seats. */
let socket: Socket | null = null;

export function getSocket(): Socket {
  socket ??= io({ path: '/socket.io', withCredentials: true });
  return socket;
}
