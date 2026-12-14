import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export type DeviceStatus = { state: string; address: string; port: number; expoPort: number };
interface NativePreview {
  openPreview(base: string, token: string, id: string, metroPort: number): Promise<number>;
  closePreview(port: number): void;
}
interface AndroidDev extends NativePreview {
  openPreviewFile?(contentUri: string, title: string): Promise<boolean>;
  status(): DeviceStatus;
  openSettings(): void;
  startAdb(base: string, token: string, port: number, pair: boolean, pairingPort: number, code: string): Promise<void>;
  stopAdb(): void;
  closeExpo(): void;
}
export const nativePreview = requireOptionalNativeModule<NativePreview>('KittyDev');
export const androidDev = Platform.OS === 'android' ? nativePreview as AndroidDev | null : null;
