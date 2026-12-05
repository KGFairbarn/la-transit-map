import { LA_AGENCIES } from '../src/shared/agencies';
import { fetchWithTimeout } from './utils';

async function probe(label: string, url: string) {
  const t0 = Date.now();
  try {
    const res = await fetchWithTimeout(url, { timeoutMs: 12000 });
    const ct = res.headers.get('content-type') || 'unknown';
    const buf = await res.arrayBuffer();
    console.log(
      `${res.ok ? 'OK  ' : 'FAIL'} ${String(res.status).padEnd(4)} ${String(Date.now() - t0).padStart(5)}ms ` +
        `${String(buf.byteLength).padStart(10)}B  ${label.padEnd(28)} ${ct.split(';')[0]}`
    );
  } catch (err) {
    console.log(`ERR  ---- ${String(Date.now() - t0).padStart(5)}ms          0B  ${label.padEnd(28)} ${(err as Error).message}`);
  }
}

async function main() {
  console.log('Probing Greater LA Transit Feeds...\n');
  const tasks: Array<Promise<void>> = [];
  tasks.push(probe('amtraker:trains', 'https://api.amtraker.com/v3/trains'));

  for (const a of LA_AGENCIES) {
    if (a.feeds.gbfsDiscoveryUrl) {
      tasks.push(probe(`${a.id}:gbfs`, a.feeds.gbfsDiscoveryUrl));
    }
    if (a.feeds.gtfsRtVehiclePositionsUrl && !a.feeds.apiKeyEnvVar) {
      tasks.push(probe(`${a.id}:gtfs-rt-vp`, a.feeds.gtfsRtVehiclePositionsUrl));
    }
    if (a.feeds.gtfsStaticUrl) {
      tasks.push(probe(`${a.id}:gtfs-static`, a.feeds.gtfsStaticUrl));
    }
  }
  await Promise.all(tasks);
}

main();
