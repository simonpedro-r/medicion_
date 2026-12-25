# Medir con cámara

App web para medir distancias en vivo con la cámara del teléfono: https://simonpedro-r.github.io/medicion_/

1. Pon una hoja de papel (carta, A4 u oficio) junto a lo que vas a medir, en el mismo plano.
2. La app la reconoce sola y la marca en azul. De ella sale la escala y la corrección de perspectiva.
3. Marca dos o más puntos tocando la pantalla o con el botón +.

Solo mide bien lo que está en el mismo plano que la referencia.

- `index.html`: interfaz y geometría.
- `detector.js`: reconocimiento de la referencia con OpenCV.js, en un Worker.

No necesita compilación, pero sí https para usar la cámara.
