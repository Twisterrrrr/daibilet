/** A partial schedule must not masquerade as authoritative availability. */
export class LandingScheduleLimitExceeded extends Error {
  constructor() {
    super('Selected schedule exceeds the preview budget');
    this.name = 'LandingScheduleLimitExceeded';
  }
}
