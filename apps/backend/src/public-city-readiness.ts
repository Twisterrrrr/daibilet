export class CitySnapshotUnavailable extends Error {
  constructor() {
    super('City snapshot unavailable');
    this.name = 'CitySnapshotUnavailable';
  }
}
