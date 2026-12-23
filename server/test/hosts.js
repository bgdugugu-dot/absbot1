// Lets a test use the real Evomi host name while talking to a stand-in on this machine.
import net from 'node:net';
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0];
  if (o && typeof o === 'object' && o.host === 'rp.evomi.com') o.host = '127.0.0.1';
  return connect.apply(this, a);
};
