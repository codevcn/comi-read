import {RedirectCommand, ResolveFn, Router} from '@angular/router';
import {inject} from '@angular/core';
import {catchError, of, switchMap} from 'rxjs';
import {SeriesService} from '../_services/series.service';
import {Series} from '../_models/series';
import {isValidResolvedEntity, parsePositiveRouteId, redirectTo} from './resolver-utils';

export const seriesResolver: ResolveFn<Series | RedirectCommand> = (route) => {
  const seriesService = inject(SeriesService);
  const router = inject(Router);

  const seriesId = parsePositiveRouteId(route.paramMap.get('seriesId') ?? route.parent?.paramMap.get('seriesId'));
  if (seriesId === null) {
    console.error('Series ID not found in route params or invalid');
    return of(redirectTo(router, '/home'));
  }

  return seriesService.getSeries(seriesId).pipe(
    switchMap(series => of(isValidResolvedEntity(series) ? series : redirectTo(router, '/home'))),
    catchError(() => of(redirectTo(router, '/home')))
  );
};
