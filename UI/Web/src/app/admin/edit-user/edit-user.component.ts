import {ChangeDetectionStrategy, Component, computed, effect, inject, model, OnInit, signal} from '@angular/core';
import {NgbActiveModal} from '@ng-bootstrap/ng-bootstrap';
import {SentenceCasePipe} from '../../_pipes/sentence-case.pipe';
import {RestrictionSelectorComponent} from '../../user-settings/restriction-selector/restriction-selector.component';
import {translate, TranslocoDirective} from "@jsverse/transloco";
import {ServerSettings} from "../_models/server-settings";
import {allIdentityProviders, IdentityProvider} from "../../_models/user/user";
import {IdentityProviderPipePipe} from "../../_pipes/identity-provider.pipe";
import {
  MultiCheckBoxItem,
  SettingMultiCheckBox
} from "../../settings/_components/setting-multi-check-box/setting-multi-check-box.component";
import {LibraryService} from "../../_services/library.service";
import {AccountService, allRoles, Role} from "../../_services/account.service";
import {Member} from "../../_models/auth/member";
import {Library} from "../../_models/library/library";
import {AgeRestriction} from "../../_models/metadata/age-restriction";
import {ValidationErrorsComponent} from "../../shared/_components/validation-errors/validation-errors.component";
import {FormFieldDirective} from "../../_directives/form-field.directive";
import {disabled, form, FormField, required, validate} from "@angular/forms/signals";
import {UpdateUserRequest} from "../../_models/user/update-user-request";
import {SettingSelectComponent} from "../../settings/_components/setting-enum-select/setting-select.component";
import {usernameValidator} from "../../_validators/username.validator";

const EmailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface EditUserForm {
  email: string;
  username: string;
  identityProvider: IdentityProvider;
  roles: Role[];
  libraries: number[];
}

@Component({
  selector: 'app-edit-user',
  templateUrl: './edit-user.component.html',
  styleUrls: ['./edit-user.component.scss'],
  imports: [RestrictionSelectorComponent, SentenceCasePipe, TranslocoDirective,
    IdentityProviderPipePipe, SettingMultiCheckBox, ValidationErrorsComponent, FormFieldDirective, FormField, SettingSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class EditUserComponent implements OnInit {

  private readonly accountService = inject(AccountService);
  private readonly libraryService = inject(LibraryService);
  protected readonly modal = inject(NgbActiveModal);

  member = model.required<Member>();
  settings = model.required<ServerSettings>();

  protected readonly isAdmin = this.accountService.hasAdminRole;
  protected readonly isAssignOnly = computed(() => !this.isAdmin());

  isLocked = computed(() => {
    const setting = this.settings();
    const member = this.member();
    return setting.oidcConfig.syncUserSettings && member.identityProvider === IdentityProvider.OpenIdConnect;
  });

  libraries = signal<Library[]>([]);
  libraryOptions = computed<MultiCheckBoxItem<number>[]>(() => this.libraries().map(l => {
    return { label: l.name, value: l.id };
  }));
  roleOptions: MultiCheckBoxItem<Role>[] = allRoles.map(r => {
    return { label: r, value: r, disableFunc: (role: Role, selected: Role[]) => {
        if (role === Role.Admin && this.isAssignOnly()) return true;
        return role !== Role.Admin && selected.includes(Role.Admin);
      }}
  });

  selectedRestriction!: AgeRestriction;
  isSaving = signal(false);

  private readonly userFormModel = signal<EditUserForm>({
    email: '',
    username: '',
    roles: [],
    identityProvider: IdentityProvider.Kavita,
    libraries: []
  });
  userForm = form(this.userFormModel, (schemaPath) => {
    disabled(schemaPath.email, { when: () => this.isAssignOnly() });
    disabled(schemaPath.username, { when: () => this.isAssignOnly() });
    disabled(schemaPath.identityProvider, { when: () => this.isAssignOnly() });
    required(schemaPath.email);
    validate(schemaPath.email, (ctx) => {
      const value = ctx.value();
      if (value === this.member().email) {
        return null
      }

      if (EmailRegex.test(value)) {
        return null;
      }

      return {kind: 'pattern'};
    });

    required(schemaPath.username);
    usernameValidator(schemaPath.username);

    required(schemaPath.identityProvider);
  });

  hasAdminRoleSelected = computed(() => {
    return this.userForm.roles().value().includes(Role.Admin);
  });

  readOnlyWarning = computed(() => {
    const roles = this.userForm.roles().value();
    return roles.includes(Role.ReadOnly)
      ? translate('edit-user.warning-read-only')
      : undefined;
  });

  constructor() {
    effect(() => {
      const newIdentityProvider = this.userForm.identityProvider().value();
      if (newIdentityProvider === IdentityProvider.OpenIdConnect) return;
      this.member.update(m => ({
        ...m,
        identityProvider: newIdentityProvider,
      }));
    });

  }


  ngOnInit(): void {
    if (this.isAdmin()) {
      this.libraryService.getLibraries().subscribe(libraries => this.libraries.set(libraries));
    }

    this.userForm.email().value.set(this.member().email);
    this.userForm.username().value.set(this.member().username);
    this.userForm.identityProvider().value.set(this.member().identityProvider);
    this.userForm.roles().value.set(this.member().roles);
    this.userForm.libraries().value.set((this.member().libraries ?? []).map(l => l.id));

    this.selectedRestriction = this.member().ageRestriction;
  }

  updateRestrictionSelection(restriction: AgeRestriction) {
    this.selectedRestriction = restriction;
  }

  close() {
    this.modal.close(false);
  }

  save() {
    this.isSaving.set(true);
    if (this.isAssignOnly()) {
      this.accountService.updateUserRoles(this.member().id, this.userForm.roles().value()).subscribe({
        next: () => {
          this.modal.close(true);
        },
        error: err => {
          console.error(err);
          this.isSaving.set(false);
        }
      });
      return;
    }

    const model = {
      ...this.userFormModel(),
      userId: this.member().id,
      ageRestriction: this.selectedRestriction
    } as UpdateUserRequest;

    this.accountService.update(model).subscribe({
      next: () => {
        this.modal.close(true);
      },
      error: err => {
        console.error(err);
        this.isSaving.set(false);
      }
    });
  }

  protected readonly IdentityProvider = IdentityProvider;
  protected readonly IdentityProviders = allIdentityProviders;
}
