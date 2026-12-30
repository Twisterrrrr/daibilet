/** TOTP setup URI is generated in the browser only, never sent to a QR service. */
export function ownerAuthenticatorUri(secret: string): string {
  if (!/^[A-Z2-7]{32}$/u.test(secret)) throw new Error('Invalid authenticator setup key');
  const params = new URLSearchParams({ secret, issuer: 'DAIBILET', algorithm: 'SHA1', digits: '6', period: '30' });
  return 'otpauth://totp/' + encodeURIComponent('DAIBILET:admin') + '?' + params.toString();
}
