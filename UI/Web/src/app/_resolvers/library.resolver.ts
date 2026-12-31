import {RedirectCommand, ResolveFn, Router} from '@angular/router';
import {inject} from '@angular/core';
import {catchError, of, switchMap} from 'rxjs';
import {Library} from '../_models/library/library';
import {LibraryService} from '../_services/library.service';
import {isValidResolvedEntity, parsePositiveRouteId, redirectTo} from './resolver-utils';

/**
 * Get Library is an admin-restricted API, in the case the user is not an Admin, this will return a Library with just the id/type/name
 */
export const libraryResolver: ResolveFn<Library | RedirectCommand> = (route) => {
  const libraryService = inject(LibraryService);
  const router = inject(Router);

  const libId = parsePositiveRouteId(route.paramMap.get('libraryId') ?? route.parent?.paramMap.get('libraryId'));
  if (libId === null) {
    console.error('Library ID not found in route params or invalid');
    return of(redirectTo(router, '/home'));
  }

  return libraryService.getLibrary(libId).pipe(
    switchMap(library => of(isValidResolvedEntity(library) ? library : redirectTo(router, '/home'))),
    catchError(() => of(redirectTo(router, '/home')))
  );
};
