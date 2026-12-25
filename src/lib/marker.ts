import type { LatLng } from './geo';

export interface HtmlMarker {
  move(position: LatLng): void;
  remove(): void;
}

/** 好きな HTML を地図の上に置く。地図の読み込みが終わってから呼ぶこと。 */
export function addHtmlMarker(
  map: google.maps.Map,
  element: HTMLElement,
  start: LatLng,
  { interactive = false } = {},
): HtmlMarker {
  class Marker extends google.maps.OverlayView {
    position = new google.maps.LatLng(start);

    override onAdd(): void {
      const panes = this.getPanes()!;
      (interactive ? panes.overlayMouseTarget : panes.markerLayer).appendChild(element);
      if (interactive) google.maps.OverlayView.preventMapHitsFrom(element);
    }

    override draw(): void {
      const point = this.getProjection()?.fromLatLngToDivPixel(this.position);
      if (point) element.style.transform = `translate(${point.x}px, ${point.y}px)`;
    }

    override onRemove(): void {
      element.remove();
    }
  }

  element.classList.add('map-marker');
  const marker = new Marker();
  marker.setMap(map);
  return {
    move(position) {
      marker.position = new google.maps.LatLng(position);
      marker.draw();
    },
    remove: () => marker.setMap(null),
  };
}
