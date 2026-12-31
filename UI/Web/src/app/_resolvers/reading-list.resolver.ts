import {RedirectCommand, ResolveFn, Router} from '@angular/router';
import {inject} from '@angular/core';
import {catchError, of, switchMap} from 'rxjs';
import {ReadingList} from '../_models/reading-list/reading-list';
import {ReadingListService} from '../_services/reading-list.service';
import {isValidResolvedEntity, parsePositiveRouteId, redirectTo} from './resolver-utils';

export const readingListResolver: ResolveFn<ReadingList | RedirectCommand> = (route) => {
  const readingListService = inject(ReadingListService);
  const router = inject(Router);

  const readingListId = parsePositiveRouteId(
    route.paramMap.get('readingListId') ?? route.parent?.paramMap.get('readingListId')
  );
  if (readingListId === null) {
    console.error('Reading List ID not found in route params or invalid');
    return of(redirectTo(router, '/home'));
  }

  return readingListService.getReadingList(readingListId).pipe(
    switchMap(readingList => of(isValidResolvedEntity(readingList) ? readingList : redirectTo(router, '/home'))),
    catchError(() => of(redirectTo(router, '/home')))
  );
};
