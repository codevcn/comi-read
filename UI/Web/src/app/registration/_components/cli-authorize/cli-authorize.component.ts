import { ChangeDetectionStrategy, Component, inject, OnInit, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { environment } from '../../../../environments/environment';
import { AccountService } from '../../../_services/account.service';
import { SplashContainerComponent } from '../splash-container/splash-container.component';

interface AuthorizeResponse {
  code: string;
  state: string;
  redirect_uri: string;
  expires_in: number;
}

const LOOPBACK_REDIRECT_RE = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/callback$/;
const ALLOWED_CLIENTS = new Set(['comiread-cli', 'comiread-gui']);

@Component({
  selector: 'app-cli-authorize',
  standalone: true,
  imports: [SplashContainerComponent],
  templateUrl: './cli-authorize.component.html',
  styleUrl: './cli-authorize.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CliAuthorizeComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  protected readonly accountService = inject(AccountService);

  protected readonly redirectUri = signal<string>('');
  protected readonly scope = signal<string>('openid profile email offline_access ingest');
  protected readonly state = signal<string>('');
  protected readonly nonce = signal<string>('');
  protected readonly challenge = signal<string>('');
  protected readonly challengeMethod = signal<string>('S256');
  protected readonly clientId = signal<string>('comiread-cli');
  protected readonly deviceName = signal<string>('device');
  protected readonly loading = signal<boolean>(false);
  protected readonly errorMsg = signal<string>('');
  protected readonly completed = signal<boolean>(false);
  protected readonly denied = signal<boolean>(false);

  ngOnInit(): void {
    const qp = this.route.snapshot.queryParamMap;
    const responseType = (qp.get('response_type') ?? '').trim();
    const clientId = (qp.get('client_id') ?? '').trim();
    const redirectUri = (qp.get('redirect_uri') ?? '').trim();
    const scope = (qp.get('scope') ?? 'openid profile email offline_access ingest').trim();
    const state = (qp.get('state') ?? '').trim();
    const nonce = (qp.get('nonce') ?? '').trim();
    const challenge = (qp.get('code_challenge') ?? '').trim();
    const challengeMethod = (qp.get('code_challenge_method') ?? '').trim();
    const device = (qp.get('device') ?? 'device').trim();

    this.clientId.set(clientId || 'comiread-cli');
    this.deviceName.set(device || 'device');

    if (responseType !== 'code') {
      this.errorMsg.set('Tham số response_type không hợp lệ (chỉ hỗ trợ code).');
      return;
    }
    if (!ALLOWED_CLIENTS.has(clientId)) {
      this.errorMsg.set('Ứng dụng yêu cầu (client_id) không được hỗ trợ.');
      return;
    }
    const match = LOOPBACK_REDIRECT_RE.exec(redirectUri);
    const port = match ? Number(match[1]) : 0;
    if (!match || !Number.isInteger(port) || port < 1024 || port > 65535) {
      this.errorMsg.set('redirect_uri không hợp lệ (chỉ chấp nhận http://127.0.0.1:<1024-65535>/callback).');
      return;
    }
    if (challengeMethod !== 'S256') {
      this.errorMsg.set('Phương thức PKCE không hợp lệ (bắt buộc S256).');
      return;
    }
    if (!scope.split(/\s+/).includes('openid')) {
      this.errorMsg.set('Thiếu phạm vi bắt buộc openid.');
      return;
    }
    if (state.length < 16 || challenge.length < 43 || nonce.length < 16) {
      this.errorMsg.set('Tham số bảo mật (state / nonce / code_challenge) bị thiếu hoặc không hợp lệ.');
      return;
    }

    this.redirectUri.set(redirectUri);
    this.scope.set(scope);
    this.state.set(state);
    this.nonce.set(nonce);
    this.challenge.set(challenge);
    this.challengeMethod.set(challengeMethod);
  }

  approve(): void {
    if (this.loading() || this.errorMsg()) return;
    this.loading.set(true);
    this.errorMsg.set('');

    this.http
      .post<AuthorizeResponse>(`${environment.apiUrl}ingest/auth/authorize`, {
        response_type: 'code',
        client_id: this.clientId(),
        redirect_uri: this.redirectUri(),
        scope: this.scope(),
        state: this.state(),
        nonce: this.nonce(),
        code_challenge: this.challenge(),
        code_challenge_method: this.challengeMethod(),
        deviceName: this.deviceName(),
      })
      .subscribe({
        next: (res) => {
          this.completed.set(true);
          this.loading.set(false);
          const target = new URL(res.redirect_uri || this.redirectUri());
          target.searchParams.set('code', res.code);
          target.searchParams.set('state', res.state);
          window.location.href = target.toString();
        },
        error: (err) => {
          this.loading.set(false);
          const msg = err?.error?.message || err?.message || 'Không thể cấp quyền cho thiết bị.';
          this.errorMsg.set(String(msg));
        },
      });
  }

  deny(): void {
    if (this.redirectUri() && this.state()) {
      this.denied.set(true);
      const target = new URL(this.redirectUri());
      target.searchParams.set('error', 'access_denied');
      target.searchParams.set('state', this.state());
      window.location.href = target.toString();
      return;
    }
    void this.router.navigateByUrl('/home');
  }
}
