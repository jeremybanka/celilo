import { NetworkBuilder, network } from './network-builder';

/** Single caddy machine in the DMZ — basic web server deployment */
export const CADDY_DEPLOYMENT = (): NetworkBuilder => network().dmz({ caddy: '10.0.10.10' });

/** Full stack: web server, identity provider, database */
export const FULL_STACK = (): NetworkBuilder =>
  network()
    .dmz({ caddy: '10.0.10.10' })
    .app({ idp: '10.0.20.100' })
    .secure({ db: '10.0.30.50' });

/** Minimal: no dynamic machines, just fixed infrastructure */
export const INFRASTRUCTURE_ONLY = (): NetworkBuilder => network();

/** Multiple DMZ machines for testing multi-service deployments */
export const MULTI_DMZ = (): NetworkBuilder =>
  network().dmz({
    caddy: '10.0.10.10',
    'web-app': '10.0.10.20',
  });
