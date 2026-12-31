import {RedirectCommand, ResolveFn, Router} from '@angular/router';
import {inject} from '@angular/core';
import {catchError, of, switchMap} from 'rxjs';
import {ChapterService} from '../_services/chapter.service';
import {Chapter} from '../_models/chapter';
import {isValidResolvedEntity, parsePositiveRouteId, redirectTo} from './resolver-utils';

export const chapterResolver: ResolveFn<Chapter | RedirectCommand> = (route) => {
  const chapterService = inject(ChapterService);
  const router = inject(Router);

  const chapterId = parsePositiveRouteId(route.paramMap.get('chapterId') ?? route.parent?.paramMap.get('chapterId'));
  if (chapterId === null) {
    console.error('Chapter ID not found in route params or invalid');
    return of(redirectTo(router, '/home'));
  }

  return chapterService.getChapterMetadata(chapterId).pipe(
    switchMap(chapter => of(isValidResolvedEntity(chapter) ? chapter : redirectTo(router, '/home'))),
    catchError(() => of(redirectTo(router, '/home')))
  );
};
