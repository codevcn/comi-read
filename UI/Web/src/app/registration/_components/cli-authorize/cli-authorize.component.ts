import { ChangeDetectionStrategy, Component, computed, inject, OnInit, signal } from '@angular/core';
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

const CLIENT_LABELS: Record<string, string> = {
  'comiread-cli': 'Comi Read CLI',
  'comiread-gui': 'Comi Read Desktop',
};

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

  protected readonly appDisplayName = computed<string>(() => {
    const id = this.clientId();
    return CLIENT_LABELS[id] ?? id;
  });

  protected readonly permissionItems = computed<string[]>(() => {
    const scopes = new Set(this.scope().split(/\s+/).filter(Boolean));
    const items: string[] = [];

    if (scopes.has('profile') && scopes.has('email')) {
      items.push('Xem tên tài khoản và email của bạn');
    } else if (scopes.has('profile')) {
      items.push('Xem thông tin hồ sơ tài khoản của bạn');
    } else if (scopes.has('email')) {
      items.push('Xem địa chỉ email của bạn');
    } else if (scopes.has('openid')) {
      items.push('Xác nhận danh tính tài khoản Comi Read của bạn');
    }

    if (scopes.has('ingest')) {
      items.push('Xem danh sách thư viện và tải truyện lên Comi Read');
    }

    if (scopes.has('offline_access')) {
      items.push('Duy trì phiên đăng nhập trên thiết bị này cho tới khi bạn đăng xuất');
    }

    return items;
  });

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
      this.errorMsg.set('Liên kết cấp quyền không hợp lệ. Vui lòng thử đăng nhập lại từ ứng dụng.');
      return;
    }
    if (!ALLOWED_CLIENTS.has(clientId)) {
      this.errorMsg.set('Ứng dụng yêu cầu đăng nhập không được hỗ trợ.');
      return;
    }
    const match = LOOPBACK_REDIRECT_RE.exec(redirectUri);
    const port = match ? Number(match[1]) : 0;
    if (!match || !Number.isInteger(port) || port < 1024 || port > 65535) {
      this.errorMsg.set('Địa chỉ phản hồi của ứng dụng không hợp lệ. Vui lòng thử đăng nhập lại từ ứng dụng.');
      return;
    }
    if (challengeMethod !== 'S256') {
      this.errorMsg.set('Yêu cầu đăng nhập không đáp ứng tiêu chuẩn bảo mật. Vui lòng cập nhật ứng dụng và thử lại.');
      return;
    }
    if (!scope.split(/\s+/).includes('openid')) {
      this.errorMsg.set('Yêu cầu đăng nhập thiếu quyền xác thực cần thiết.');
      return;
    }
    if (state.length < 16 || challenge.length < 43 || nonce.length < 16) {
      this.errorMsg.set('Liên kết cấp quyền bị thiếu hoặc không hợp lệ. Vui lòng thử đăng nhập lại từ ứng dụng.');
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
