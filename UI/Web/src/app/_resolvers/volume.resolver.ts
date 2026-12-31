import {RedirectCommand, ResolveFn, Router} from '@angular/router';
import {inject} from '@angular/core';
import {catchError, of, switchMap} from 'rxjs';
import {Volume} from '../_models/volume';
import {VolumeService} from '../_services/volume.service';
import {isValidResolvedEntity, parsePositiveRouteId, redirectTo} from './resolver-utils';

export const volumeResolver: ResolveFn<Volume | RedirectCommand> = (route) => {
  const volumeService = inject(VolumeService);
  const router = inject(Router);

  const volumeId = parsePositiveRouteId(route.paramMap.get('volumeId') ?? route.parent?.paramMap.get('volumeId'));
  if (volumeId === null) {
    console.error('Volume ID not found in route params or invalid');
    return of(redirectTo(router, '/home'));
  }

  return volumeService.getVolumeMetadata(volumeId).pipe(
    switchMap(volume => of(isValidResolvedEntity(volume) ? volume : redirectTo(router, '/home'))),
    catchError(() => of(redirectTo(router, '/home')))
  );
};
