'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarDays, ChevronDown, MapPin, Shapes, Sparkles } from 'lucide-react';

import { buildCatalogHref } from '@/lib/catalog-url';
import type { PublicCatalogDto, PublicDestinationDto } from '@daibilet/contracts/public';

type MenuName = 'city' | 'category' | 'occasion' | 'date';

type Props = {
  destinations: PublicDestinationDto[];
  categories: NonNullable<PublicCatalogDto['facets']['categories']>;
  catalogLists: NonNullable<PublicCatalogDto['facets']['catalogLists']>;
  citySlug?: string | null;
  cityName?: string | null;
};

function cityHref(slug: string | null) {
  return slug ? `/afisha?${new URLSearchParams({ city: slug })}` : '/afisha';
}

export function AfishaDiscoveryFilters({ destinations, categories, catalogLists, citySlug, cityName }: Props) {
  const router = useRouter();
  const [openMenu, setOpenMenu] = useState<MenuName | null>(null);
  const [cityQuery, setCityQuery] = useState('');
  const [datePickerValue, setDatePickerValue] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const cityInputRef = useRef<HTMLInputElement>(null);
  const triggerRefs = useRef<Partial<Record<MenuName, HTMLButtonElement | null>>>({});

  const cities = useMemo(
    () => destinations.filter((destination) => destination.events > 0).slice().sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    [destinations],
  );
  const filteredCities = useMemo(() => {
    const needle = cityQuery.trim().toLocaleLowerCase('ru');
    return needle ? cities.filter((city) => city.name.toLocaleLowerCase('ru').includes(needle)) : cities;
  }, [cities, cityQuery]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        triggerRefs.current[openMenu]?.focus();
        setOpenMenu(null);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    if (openMenu === 'city') requestAnimationFrame(() => cityInputRef.current?.focus());
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const toggle = (menu: MenuName) => {
    setCityQuery('');
    setOpenMenu((current) => current === menu ? null : menu);
  };
  const activeCity = cityName || cities.find((city) => city.slug === citySlug || city.sourceSlug === citySlug)?.name;

  const navigateToDate = (date?: string, range?: { from: string; to: string }) => {
    const query = new URLSearchParams();
    if (citySlug) query.set('city', citySlug);
    if (date) query.set('date', date);
    if (range) {
      query.set('from', range.from);
      query.set('to', range.to);
    }
    setOpenMenu(null);
    router.push(`/events${query.size ? `?${query.toString()}` : ''}`);
  };

  const navigateToMonth = () => {
    const today = new Date();
    const formatDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const from = formatDay(today);
    const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    const to = formatDay(monthEnd);
    navigateToDate(undefined, { from, to });
  };

  const navigateToNextMonth = () => {
    const today = new Date();
    const nextMonthStart = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    const nextMonthEnd = new Date(today.getFullYear(), today.getMonth() + 2, 0);
    const formatDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const from = formatDay(nextMonthStart);
    const to = formatDay(nextMonthEnd);
    navigateToDate(undefined, { from, to });
  };

  const navigateToPickedDate = (value: string) => {
    setDatePickerValue(value);
    if (value) navigateToDate(undefined, { from: value, to: value });
  };

  return (
    <div className="afisha-discovery" ref={rootRef} aria-label="Быстрый выбор афиши">
      <div className="afisha-discovery__item">
        <button ref={(node) => { triggerRefs.current.city = node; }} type="button" className={`afisha-discovery__trigger${citySlug ? ' is-selected' : ''}`} aria-expanded={openMenu === 'city'} aria-haspopup="true" onClick={() => toggle('city')}>
          <MapPin aria-hidden="true" /><span>{activeCity || 'Город'}</span><ChevronDown aria-hidden="true" className="afisha-discovery__chevron" />
        </button>
        {openMenu === 'city' ? (
          <div className="afisha-discovery__menu afisha-discovery__menu--cities" aria-label="Выберите город">
            <label className="afisha-discovery__search"><MapPin aria-hidden="true" /><input ref={cityInputRef} value={cityQuery} onChange={(event) => setCityQuery(event.target.value)} placeholder="Найти город" aria-label="Найти город" /></label>
            <Link href={cityHref(null)} className={`afisha-discovery__option${!citySlug ? ' is-active' : ''}`} onClick={() => setOpenMenu(null)}><span>Вся Россия</span></Link>
            {filteredCities.map((city) => {
              const slug = city.slug || city.sourceSlug || city.name;
              const selected = slug === citySlug || city.name === cityName;
              return <Link key={city.id || slug} href={cityHref(slug)} className={`afisha-discovery__option${selected ? ' is-active' : ''}`} onClick={() => setOpenMenu(null)}><span>{city.name}</span><small>{city.events.toLocaleString('ru-RU')}</small></Link>;
            })}
            {!filteredCities.length ? <p className="afisha-discovery__empty">Город не найден</p> : null}
          </div>
        ) : null}
      </div>

      <div className="afisha-discovery__item">
        <button ref={(node) => { triggerRefs.current.date = node; }} type="button" className="afisha-discovery__trigger" aria-expanded={openMenu === 'date'} aria-haspopup="true" onClick={() => toggle('date')}>
          <CalendarDays aria-hidden="true" /><span>Дата</span><ChevronDown aria-hidden="true" className="afisha-discovery__chevron" />
        </button>
        {openMenu === 'date' ? <div className="afisha-discovery__menu" aria-label="Выбрать дату мероприятий">
          <button type="button" className="afisha-discovery__option" onClick={() => navigateToDate('today')}><span>Сегодня</span></button>
          <button type="button" className="afisha-discovery__option" onClick={() => navigateToDate('tomorrow')}><span>Завтра</span></button>
          <button type="button" className="afisha-discovery__option" onClick={() => navigateToDate('weekend')}><span>На выходных</span></button>
          <button type="button" className="afisha-discovery__option" onClick={navigateToMonth}><span>В этом месяце</span></button>
          <button type="button" className="afisha-discovery__option" onClick={navigateToNextMonth}><span>В следующем месяце</span></button>
          <label className="afisha-discovery__date-option">
            <CalendarDays aria-hidden="true" />
            <span>Выбрать дату</span>
            <input type="date" value={datePickerValue} aria-label="Выбрать дату" onChange={(event) => navigateToPickedDate(event.target.value)} />
          </label>
        </div> : null}
      </div>

      <div className="afisha-discovery__item">
        <button ref={(node) => { triggerRefs.current.category = node; }} type="button" className="afisha-discovery__trigger" aria-expanded={openMenu === 'category'} aria-haspopup="true" onClick={() => toggle('category')}>
          <Shapes aria-hidden="true" /><span>Категории</span><ChevronDown aria-hidden="true" className="afisha-discovery__chevron" />
        </button>
        {openMenu === 'category' ? <div className="afisha-discovery__menu" aria-label="Категории мероприятий">
          {categories.filter((category) => category.events > 0).map((category) => <Link key={category.name} href={buildCatalogHref({ category: category.name, city: citySlug || undefined })} className="afisha-discovery__option" onClick={() => setOpenMenu(null)}><span>{category.name}</span><small>{category.events.toLocaleString('ru-RU')}</small></Link>)}
        </div> : null}
      </div>

      <div className="afisha-discovery__item">
        <button ref={(node) => { triggerRefs.current.occasion = node; }} type="button" className="afisha-discovery__trigger" aria-expanded={openMenu === 'occasion'} aria-haspopup="true" onClick={() => toggle('occasion')}>
          <Sparkles aria-hidden="true" /><span>Подходит для</span><ChevronDown aria-hidden="true" className="afisha-discovery__chevron" />
        </button>
        {openMenu === 'occasion' ? <div className="afisha-discovery__menu" aria-label="Подходит для">
          {catalogLists.filter((list) => list.events > 0 && list.key !== 'weekend').map((list) => <Link key={list.key} href={buildCatalogHref({ tag: list.key, city: citySlug || undefined })} className="afisha-discovery__option" onClick={() => setOpenMenu(null)}><span>{list.title}</span><small>{list.events.toLocaleString('ru-RU')}</small></Link>)}
        </div> : null}
      </div>
    </div>
  );
}
