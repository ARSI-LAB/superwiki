import { nativeImage } from 'electron';
import image from './superwiki-dock.png?inline';

export const appIcon = nativeImage.createFromDataURL(image);
