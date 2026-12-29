import {ChangeDetectionStrategy, Component, inject, signal} from '@angular/core';
import {Router, RouterLink} from '@angular/router';
import {ToastrService} from '@openng/ngx-toastr';
import {NgbTooltip} from '@ng-bootstrap/ng-bootstrap';
import {NgTemplateOutlet} from '@angular/common';
import {SplashContainerComponent} from '../splash-container/splash-container.component';
import {translate, TranslocoDirective} from "@jsverse/transloco";
import {NavService} from "../../../_services/nav.service";
import {AccountService} from "../../../_services/account.service";
import {MemberService} from "../../../_services/member.service";
import {SettingsService} from "../../../admin/settings.service";
import {FormFieldDirective} from "../../../_directives/form-field.directive";
import {ValidationErrorsComponent} from "../../../shared/_components/validation-errors/validation-errors.component";
import {form, FormField, maxLength, minLength, pattern, required, validate} from "@angular/forms/signals";
import {usernameValidator} from "../../../_validators/username.validator";
import {catchError, forkJoin, of} from "rxjs";

const EmailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Component({
  selector: 'app-register',
  templateUrl: './register.component.html',
  styleUrls: ['./register.component.scss'],
  imports: [SplashContainerComponent, NgbTooltip, NgTemplateOutlet, TranslocoDirective, FormFieldDirective, ValidationErrorsComponent, FormField, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RegisterComponent {

  private readonly navService = inject(NavService);
  private readonly router = inject(Router);
  private readonly accountService = inject(AccountService);
  private readonly toastr = inject(ToastrService);
  private readonly memberService = inject(MemberService);
  private readonly settingsService = inject(SettingsService);

  protected readonly isFirstUser = signal(false);
  protected readonly isLoaded = signal(false);
  protected readonly isSubmitting = signal(false);

  private readonly formModel = signal({
    username: '',
    email: '',
    password: ''
  });
  protected readonly formGroup = form(this.formModel, path => {
    required(path.username);
    usernameValidator(path.username);
    validate(path.email, (ctx) => {
      const val = ctx.value().trim();
      if (!val) {
        return this.isFirstUser() ? null : {kind: 'required'};
      }
      return EmailRegex.test(val) ? null : {kind: 'pattern'};
    });
    required(path.password);
    minLength(path.password, 6);
    maxLength(path.password, 256);
    pattern(path.password, /^.{6,256}$/);
  });

  constructor() {
    this.navService.hideNavBar();
    this.navService.hideSideNav();

    forkJoin({
      adminExists: this.memberService.adminExists(),
      regStatus: this.settingsService.getRegistrationStatus().pipe(catchError(() => of({enabled: false}))),
    }).subscribe(({adminExists, regStatus}) => {
      if (adminExists && !regStatus.enabled) {
        this.router.navigateByUrl('login');
        return;
      }
      this.isFirstUser.set(!adminExists);
      this.isLoaded.set(true);
    });
  }

  submit() {
    if (!this.formGroup().valid() || this.isSubmitting()) return;
    this.isSubmitting.set(true);

    this.accountService.register(this.formModel()).subscribe({
      next: () => {
        this.isSubmitting.set(false);
        this.toastr.success(translate('toasts.account-registration-complete'));
        this.navService.handleLogin();
      },
      error: () => {
        this.isSubmitting.set(false);
      }
    });
  }
}
