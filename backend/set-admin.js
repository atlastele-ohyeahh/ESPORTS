// Usage: FIREBASE_SERVICE_ACCOUNT='...' node set-admin.js you@email.com
require('dotenv').config();const a=require('firebase-admin');
a.initializeApp({credential:a.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT))});
(async()=>{const u=await a.auth().getUserByEmail(process.argv[2]);
await a.auth().setCustomUserClaims(u.uid,{admin:true});console.log('Admin set for',u.uid,'- sign out and in again.');})();
