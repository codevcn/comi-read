import {inject} from '@angular/core';
import {CanActivateFn, Router} from '@angular/router';
import {AccountService} from '../_services/account.service';
import {APP_BASE_HREF} from "@angular/common";

export const AUTH_URL_KEY = 'kavita--auth-intersection-url';

export const authGuard: CanActivateFn = () => {
  const accountService = inject(AccountService);
  const router = inject(Router);
  const baseURL = inject(APP_BASE_HREF);

  if (accountService.isLoggedIn()) return true;

  const path = window.location.pathname + window.location.search;
  if (path !== '/login' && !path.startsWith(baseURL + 'registration') && path !== '') {
    localStorage.setItem(AUTH_URL_KEY, path);
  }
  return router.createUrlTree(['/login']);
};
