// Same precedent as intercom-endpoint/src/jssip.d.ts: no useful types ship
// for this usage. Even though the intercom client only touches JsSIP's public API
// (unlike intercom-endpoint's internals-poking), header inspection on an
// incoming INVITE comes on the newRTCSession event as `data.request` -treat
// the whole module as untyped rather than fighting partial @types coverage.
declare module 'jssip';
