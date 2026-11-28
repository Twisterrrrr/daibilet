import Link from 'next/link';

type Props = {
  mode: 'afisha' | 'catalog';
  citySlug?: string | null;
  currentQuery?: string;
};

function hrefFor(path: '/afisha' | '/events', currentQuery: string, citySlug?: string | null) {
  const params = new URLSearchParams(currentQuery);
  if (!params.has('city') && citySlug) params.set('city', citySlug);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/** A quiet route switch that keeps the user's catalog context when moving between discovery modes. */
export function AfishaCatalogModeSwitch({ mode, citySlug, currentQuery = '' }: Props) {
  const afishaHref = hrefFor('/afisha', currentQuery, citySlug);
  const catalogHref = hrefFor('/events', currentQuery, citySlug);

  return (
    <div className="events-view-switch">
      <div className="events-view-switch__inner">
        <span className="events-view-switch__label">Просмотр</span>
        <nav className="events-view-switch__segments" aria-label="Режим просмотра">
          {mode === 'afisha' ? (
            <span className="events-view-switch__active" aria-current="page">Афиша</span>
          ) : (
            <Link href={afishaHref} className="events-view-switch__link">Афиша</Link>
          )}
          {mode === 'catalog' ? (
            <span className="events-view-switch__active" aria-current="page">Каталог</span>
          ) : (
            <Link href={catalogHref} className="events-view-switch__link">Каталог</Link>
          )}
        </nav>
      </div>
    </div>
  );
}
