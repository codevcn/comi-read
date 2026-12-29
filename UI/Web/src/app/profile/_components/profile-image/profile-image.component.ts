import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
  viewChild
} from '@angular/core';
import {ImageService} from "../../../_services/image.service";
import {AccountService} from "../../../_services/account.service";
import {translate, TranslocoDirective} from "@jsverse/transloco";
import {ImageComponent} from "../../../shared/image/image.component";
import {UploadService} from "../../../_services/upload.service";
import {ToastrService} from '@openng/ngx-toastr';

type UploadState = 'idle' | 'uploading' | 'success';

@Component({
  selector: 'app-profile-image',
  imports: [
    TranslocoDirective,
    ImageComponent,
  ],
  templateUrl: './profile-image.component.html',
  styleUrl: './profile-image.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ProfileImageComponent {
  protected readonly imageService = inject(ImageService);
  protected readonly accountService = inject(AccountService);
  private readonly uploadService = inject(UploadService);
  private readonly toastr = inject(ToastrService);
  private readonly destroyRef = inject(DestroyRef);

  readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');

  userId = input.required<number>();
  showEditButton = input<boolean>(true);

  uploadState = signal<UploadState>('idle');
  uploadInProgress = computed(() => this.uploadState() === 'uploading');

  selectedFile = signal<File | null>(null);
  previewUrl = signal<string | null>(null);
  private successTimer: ReturnType<typeof setTimeout> | undefined;

  acceptableExtensions = ['.png', '.webp', '.jpg', '.jpeg'].join(',');
  maxFileSize = 5 * 1024 * 1024; // 5MB

  canUploadImage = computed(() => {
    return this.accountService.currentUser()?.id === this.userId();
  });

  canDeleteImage = computed(() => {
    return this.canUploadImage()
      && Boolean(this.accountService.currentUser()?.hasCoverImage)
      && !this.uploadInProgress()
      && this.showEditButton();
  });

  isImageUploadMode = computed(() => {
    return this.canUploadImage() && !this.uploadInProgress();
  });

  currentImageUrl = computed(() => {
    const userId = this.userId();
    return this.previewUrl() || (userId && this.imageService.getUserCoverImage(userId)) || null;
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.successTimer !== undefined) {
        clearTimeout(this.successTimer);
      }
    });
  }

  openFileSelector(): void {
    if (!this.uploadInProgress()) {
      this.fileInput().nativeElement.click();
    }
  }

  handleFileInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      this.processFile(input.files[0]);
    }
    // Reset input value to allow selecting the same file again
    input.value = '';
  }

  restProfileImage(): void {
    if (this.uploadInProgress()) return;
    this.clearSuccessTimer();
    this.uploadState.set('uploading');
    this.uploadService.updateUserCoverImage(this.userId(), '', false).subscribe({
      next: () => {
        this.previewUrl.set(null);
        this.markUploadSuccess(translate('profile-image.reset-success'));
      },
      error: () => {
        this.uploadState.set('idle');
      },
    });
  }

  private processFile(file: File): void {
    if (!this.validateFileType(file)) {
      this.toastr.error('Invalid file type. Please select a PNG, WebP, JPG, or JPEG image.');
      return;
    }

    if (!this.validateFileSize(file)) {
      this.toastr.error(`File size exceeds ${this.maxFileSize / 1024 / 1024}MB limit.`);
      return;
    }

    const previousPreview = this.previewUrl();
    this.selectedFile.set(file);
    this.clearSuccessTimer();
    this.uploadState.set('uploading');

    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target?.result as string;
      this.previewUrl.set(dataUrl);
      this.uploadService.updateUserCoverImage(this.userId(), dataUrl, false).subscribe({
        next: () => {
          this.markUploadSuccess(translate('profile-image.upload-success'));
        },
        error: () => {
          this.previewUrl.set(previousPreview);
          this.uploadState.set('idle');
        },
      });
    };
    reader.onerror = () => {
      this.uploadState.set('idle');
      this.toastr.error('Failed to read the selected image file.');
    };
    reader.readAsDataURL(file);
  }

  private markUploadSuccess(message: string): void {
    this.previewUrl.set(null);
    this.uploadState.set('success');
    this.toastr.success(message);
    this.accountService.refreshAccount().subscribe();
    this.clearSuccessTimer();
    this.successTimer = setTimeout(() => {
      this.uploadState.set('idle');
      this.successTimer = undefined;
    }, 2200);
  }

  private clearSuccessTimer(): void {
    if (this.successTimer !== undefined) {
      clearTimeout(this.successTimer);
      this.successTimer = undefined;
    }
  }

  private validateFileType(file: File): boolean {
    const validTypes = ['image/png', 'image/webp', 'image/jpeg', 'image/jpg'];
    return validTypes.includes(file.type);
  }

  private validateFileSize(file: File): boolean {
    return file.size <= this.maxFileSize;
  }
}
