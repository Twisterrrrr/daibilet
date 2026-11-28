'use client';

import { SearchAutocomplete } from '@/components/search/SearchAutocomplete.client';

type HeaderSearchProps = {
  className?: string;
  inputClassName?: string;
  placeholder?: string;
  initialQuery?: string;
  cityFilter?: string;
  /** inline - поле в потоке; overlay - кнопка в шапке с поисковой панелью. */
  variant?: 'inline' | 'overlay';
};

/** Global search is shared with contextual Events autocomplete. */
export function HeaderSearch(props: HeaderSearchProps) {
  return <SearchAutocomplete context="global" {...props} />;
}
