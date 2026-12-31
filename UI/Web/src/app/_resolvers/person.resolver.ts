import {RedirectCommand, ResolveFn, Router} from '@angular/router';
import {inject} from '@angular/core';
import {catchError, of, switchMap} from 'rxjs';
import {PersonService} from '../_services/person.service';
import {Person} from '../_models/metadata/person';
import {isValidResolvedEntity, redirectTo} from './resolver-utils';

function safeDecodeParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const personResolver: ResolveFn<Person | RedirectCommand> = (route) => {
  const personService = inject(PersonService);
  const router = inject(Router);

  const rawName = route.parent?.paramMap.get('name') || route.paramMap.get('name');
  const personName = rawName ? safeDecodeParam(rawName).trim() : '';

  if (!personName) {
    console.error('Person Name not found in route params');
    return of(redirectTo(router, '/home'));
  }

  return personService.get(personName).pipe(
    switchMap(person => of(isValidResolvedEntity(person) ? person : redirectTo(router, '/home'))),
    catchError(() => of(redirectTo(router, '/home')))
  );
};
