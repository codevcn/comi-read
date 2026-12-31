import {RedirectCommand, ResolveFn, Router} from '@angular/router';
import {inject} from '@angular/core';
import {catchError, of, switchMap} from 'rxjs';
import {UserCollection} from '../_models/collection-tag';
import {CollectionTagService} from '../_services/collection-tag.service';
import {isValidResolvedEntity, parsePositiveRouteId, redirectTo} from './resolver-utils';

export const collectionResolver: ResolveFn<UserCollection | RedirectCommand> = (route) => {
  const collectionTagService = inject(CollectionTagService);
  const router = inject(Router);

  const collectionId = parsePositiveRouteId(
    route.paramMap.get('collectionId') ?? route.parent?.paramMap.get('collectionId')
  );
  if (collectionId === null) {
    return of(redirectTo(router, '/collections'));
  }

  return collectionTagService.getCollectionById(collectionId).pipe(
    switchMap(collection => of(isValidResolvedEntity(collection) ? collection : redirectTo(router, '/collections'))),
    catchError(() => of(redirectTo(router, '/collections')))
  );
};
