import {inject} from '@angular/core';
import {CanActivateFn, Router} from '@angular/router';
import {of} from 'rxjs';
import {map} from 'rxjs/operators';
import {MemberService} from '../_services/member.service';
import {parsePositiveRouteId} from '../_resolvers/resolver-utils';

export const libraryAccessGuard: CanActivateFn = (route) => {
  const memberService = inject(MemberService);
  const router = inject(Router);

  const libraryId = parsePositiveRouteId(route.paramMap.get('libraryId') ?? route.parent?.paramMap.get('libraryId'));
  if (libraryId === null) {
    return of(router.parseUrl('/home'));
  }

  return memberService.hasLibraryAccess(libraryId).pipe(
    map(hasAccess => hasAccess || router.parseUrl('/home'))
  );
};
