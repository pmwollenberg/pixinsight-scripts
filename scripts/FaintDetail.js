// ----------------------------------------------------------------------------
// FaintDetail.js
//
// Brings out faint nebula in a noisy image, such as OIII or SII. The image is
// split into layers of small to large structures. In each layer, the script measures
// the noise and keeps only what stands out from it. What does not is replaced by the
// smooth light of the larger layers around it. A second pass uses that first clean
// image as a model of each place: it follows the wisps there and averages along them,
// not across, so that detail survives. Then dim nebula is brightened, while bright
// nebula, stars and empty sky keep their level.
//
// Large soft bumps of noise look like nebula in a single image. With two or four more
// stacks, each from a part of the frames, the script can tell: what differs is noise.
//
// Works best on a linear (not stretched) image without gradients. Stars may be in the
// image or not. The image is never changed: the result opens as a new image.
// Requires PixInsight 1.9.4 or later (V8 JavaScript runtime).
//
// This product is based on software from the PixInsight project, developed by
// Pleiades Astrophoto and its contributors (https://pixinsight.com/).
// ----------------------------------------------------------------------------

#engine v8

#feature-id    FaintDetail : Utilities > FaintDetail

#feature-info  Brings out faint nebula in noisy images such as OIII and SII, with a live \
preview. Noise is measured at every size of structure and replaced by the light around it, \
then dim nebula is brightened without touching the bright parts. The original image is not changed.

CoreApplication.ensureMinimumVersion( 1, 9, 4 );

const FD_TITLE = "FaintDetail";
const FD_VERSION = "0.6.1";
const FD_SETTINGS_KEY = "FaintDetail/adjustments";

// An image with a higher median than this is taken to be stretched.
const FD_LINEAR_MEDIAN = 0.05;

const FD_BLOCK = 32;        // side of the blocks that measure noise and brightness, in pixels
const FD_FINE = 4;          // the layers with the detail: structures up to about 16 pixels
const FD_SHARP = 3;         // the layers that need every pixel; the others use a reduced image
const FD_REDUCE = 4;        // side of the cells of the reduced image, in pixels
const FD_GLOW = 32;         // the last step that smooths the wide glow, in cells of the reduced image
const FD_LANE = 48;         // half the width of the widest dark lane, in cells of the reduced image
const FD_TILE = 384;        // side of the tiles of the sharp layers, in pixels
const FD_MARGIN = 32;       // pixels around a tile that take part in its calculation
const FD_MAX_COVER = 60;    // largest radius of a star, in pixels

// How much of the noise of single, independent pixels ends up in each layer.
const FD_LAYER_NOISE = [0.8907, 0.2007, 0.0856, 0.0413, 0.0205, 0.0103, 0.0051];

const FD_DEFAULTS = {
   amount: 0.9,      // how much of the noise is taken out
   caution: 1,       // how clearly light must stand out to count as real
   bumps: 1,         // how much of the measured large-scale noise is removed; 1 = as measured
   contrast: 2,      // how many times stronger the structures of the nebula get
   boost: 2,         // brightening of the dimmest nebula
   start: 3,         // in units of the noise of large areas; dimmer light is not boosted
   protect: 1,       // brightness that is left alone, relative to the brightest nebula
   detail: 0.5,      // extra contrast of the detail that was kept
   gradient: 2       // which entry of FD_GRADIENTS removes the gradient
};

const FD_SLIDERS = [
   ["amount", "Noise removal:", 0, 1, 2, "How much of the noise is replaced by the light around it. 1 replaces all of it. " +
      "A little noise left in looks more natural."],
   ["caution", "Caution:", 0.2, 4, 1, "How clearly something must stand out from the noise to be kept. Raise it if blotches " +
      "or worms appear in the sky. Lower it if faint wisps are lost."],
   ["bumps", "Smooth out bumps:", 0, 4, 1, "Large soft bumps in the sky are noise too, but look like nebula. The script " +
      "measures them in the darkest areas. 1 uses that measurement. Raise it if bumps are left. Lower it if large, dim nebula " +
      "disappears."],
   ["contrast", "Contrast:", 1, 5, 1, "How many times stronger the clouds, wisps and dark lanes stand out from the wide glow around " +
      "them. The image stays linear: no stretch or curve is applied, and very strong structures change less, so that bright " +
      "parts do not blow out. Stars and noise stay as they are. 1 is off."],
   ["boost", "Brighten dim parts:", 1, 20, 1, "How many times brighter the dimmest nebula gets. The brighter a part already is, " +
      "the less it changes. 1 is off."],
   ["start", "Keep the sky dark below:", 0, 20, 1, "Light dimmer than this is not brightened, in units of the noise. Raise it " +
      "if the empty sky gets gray or patchy. Lower it to reach fainter nebula."],
   ["protect", "Protect from:", 0.05, 2, 2, "Nebula at this brightness and above is not brightened. 1 is about the brightest " +
      "nebula in the image. Lower it to change only the very dim parts."],
   ["detail", "Detail in dim parts:", 0, 3, 2, "Strengthens the wisps and edges that were kept in the dim nebula. Lower it if " +
      "dark rims or grain appear. 0 is off."]
];

// ----------------------------------------------------------------------------
// Statistics and pixels
// ----------------------------------------------------------------------------

function fdMedianOf( values )
{
   let a = Float64Array.from( values );
   return fdMedianIn( a, a.length );
}

function fdMedianIn( a, n )
{
   if ( n == 0 )
      return 0;
   let middle = n >> 1;
   for ( let low = 0, high = n - 1; low < high; )
   {
      let pivot = a[(low + high) >> 1];
      let i = low, j = high;
      while ( i <= j )
      {
         while ( a[i] < pivot )
            ++i;
         while ( pivot < a[j] )
            --j;
         if ( i <= j )
         {
            let v = a[i];
            a[i++] = a[j];
            a[j--] = v;
         }
      }
      if ( middle <= j )
         high = j;
      else if ( middle >= i )
         low = i;
      else
         break;
   }
   if ( n & 1 )
      return a[middle];
   let below = a[0];
   for ( let i = 1; i < middle; ++i )
      if ( a[i] > below )
         below = a[i];
   return (below + a[middle])/2;
}

function fdRobustSigma( values, median )
{
   let a = Float64Array.from( values );
   for ( let i = 0; i < a.length; ++i )
      a[i] = Math.abs( a[i] - median );
   return 1.4826*fdMedianIn( a, a.length );
}

function fdCopyRow( row, out, at, w )
{
   if ( ArrayBuffer.isView( row ) && row.length == w )
      out.set( row, at );
   else
      for ( let x = 0; x < w; ++x )
         out[at + x] = row[x];
}

function fdIsColor( view )
{
   return view.image.numberOfNominalChannels == 3;
}

function fdMedian( view )
{
   let last = fdIsColor( view ) ? 2 : 0;
   let sum = 0;
   for ( let c = 0; c <= last; ++c )
      sum += view.image.median( new Rect, c, c );
   return sum/(last + 1);
}

function fdUniqueId( base )
{
   let taken = id =>
   {
      let w = ImageWindow.windowById( id );
      return !!w && !w.isNull;
   };
   let id = base;
   for ( let i = 1; taken( id ); ++i )
      id = base + "_" + i;
   return id;
}

function fdNewWindow( width, height, color, id )
{
   return new ImageWindow( width, height, color ? 3 : 1, 32, true, color, fdUniqueId( id ) );
}

function fdCopyMetadata( window, source )
{
   try
   {
      window.keywords = source.keywords;
      window.rgbWorkingSpace = source.rgbWorkingSpace;
      if ( source.hasAstrometricSolution )
         window.copyAstrometricSolution( source );
   }
   catch ( x )
   {
      Console.warningln( "** Some metadata was not copied to " + window.mainView.id + ": " + x.message );
   }
}

// The value below which a share of the values lies.
function fdPercentile( values, share )
{
   let a = Float64Array.from( values ).sort();
   return (a.length > 0) ? a[Math.min( a.length - 1, Math.floor( share*a.length ) )] : 0;
}

// The mean of some channels of an image, as an array of pixels from 0 to 1.
function fdReadChannels( image, channels )
{
   let w = image.width, h = image.height;
   let out = new Float32Array( w*h ), line = new Float64Array( w );
   for ( let c of channels )
   {
      let it = new ImageIterator( image, c );
      let isInteger = it.isInteger;
      for ( let y = 0, i = 0; y < h; ++y )
      {
         fdCopyRow( it[y], line, 0, w );
         for ( let x = 0; x < w; ++x, ++i )
            out[i] += (isInteger ? it.toReal( line[x] ) : line[x])/channels.length;
      }
      it.free();
   }
   return out;
}

// Noise from the differences of pixels a few steps apart, so that the slow changes
// of a nebula do not count.
function fdNoise( data, w, h, step )
{
   let total = w*h, stride = Math.max( 1, Math.floor( total/200000 ) ), d = [];
   for ( let i = 0; i < total; i += stride )
      if ( i % w + step < w )
         d.push( data[i + step] - data[i] );
   return Math.max( 1e-9, fdRobustSigma( d, fdMedianOf( d ) )/Math.SQRT2 );
}

// ----------------------------------------------------------------------------
// Stars
// ----------------------------------------------------------------------------

// The median of a ring of pixels around a position. Large rings are sampled.
function fdRing( data, w, h, x, y, r, width = 1 )
{
   let v = [];
   for ( let q = r; q < r + width; ++q )
   {
      let n = Math.min( 48, Math.max( 8, Math.round( 2*Math.PI*q ) ) );
      for ( let k = 0; k < n; ++k )
      {
         let a = 2*Math.PI*k/n;
         let i = Math.round( x + q*Math.cos( a ) ), j = Math.round( y + q*Math.sin( a ) );
         if ( i >= 0 && j >= 0 && i < w && j < h )
            v.push( data[j*w + i] );
      }
   }
   return (v.length > 0) ? fdMedianOf( v ) : 0;
}

// The center of the light above half height near a position.
function fdCenter( data, w, h, x, y, sky, reach )
{
   let cx = x, cy = y, area = 0;
   for ( let pass = 0; pass < 2; ++pass )
   {
      let px = Math.round( cx ), py = Math.round( cy ), top = 0;
      for ( let j = Math.max( 0, py - 1 ); j <= Math.min( h - 1, py + 1 ); ++j )
         for ( let i = Math.max( 0, px - 1 ); i <= Math.min( w - 1, px + 1 ); ++i )
            top = Math.max( top, data[j*w + i] - sky );
      let sx = 0, sy = 0, s = 0;
      area = 0;
      for ( let j = Math.max( 0, py - reach ); j <= Math.min( h - 1, py + reach ); ++j )
         for ( let i = Math.max( 0, px - reach ); i <= Math.min( w - 1, px + reach ); ++i )
         {
            let v = data[j*w + i] - sky - top/2;
            if ( v > 0 )
            {
               sx += v*i;
               sy += v*j;
               s += v;
               ++area;
            }
         }
      if ( s <= 0 )
         return null;
      cx = sx/s;
      cy = sy/s;
   }
   return { x: cx, y: cy, halfWidth: Math.sqrt( area/Math.PI ) };
}

// Whether no pixel next to this one is brighter, also at the border of the image.
function fdIsPeak( data, x, y, w, h )
{
   let v = data[y*w + x];
   for ( let j = Math.max( 0, y - 1 ); j <= Math.min( h - 1, y + 1 ); ++j )
      for ( let i = Math.max( 0, x - 1 ); i <= Math.min( w - 1, x + 1 ); ++i )
         if ( data[j*w + i] > v )
            return false;
   return true;
}

/*
 * Finds the stars in an image. Each has a center, a height, its half
 * width at half height, and whether its center is clipped.
 */
function fdFindStars( data, w, h )
{
   const TILE = 128;
   let brightest = 0;
   for ( let i = 0; i < data.length; ++i )
      if ( data[i] > brightest )
         brightest = data[i];
   // Only an image that comes near white can have clipped stars.
   let clipped = (brightest > 0.5) ? 0.85*brightest : 2;
   let noise = fdNoise( data, w, h, 1 );
   let found = [];
   for ( let ty = 0; ty < h; ty += TILE )
      for ( let tx = 0; tx < w; tx += TILE )
      {
         let xEnd = Math.min( w, tx + TILE ), yEnd = Math.min( h, ty + TILE ), sample = [];
         for ( let y = ty; y < yEnd; y += 3 )
            for ( let x = tx; x < xEnd; x += 3 )
               sample.push( data[y*w + x] );
         let threshold = fdMedianOf( sample ) + 7*noise;
         for ( let y = ty; y < yEnd; ++y )
            for ( let x = tx; x < xEnd; ++x )
            {
               let v = data[y*w + x];
               if ( v < threshold || !fdIsPeak( data, x, y, w, h ) )
                  continue;
               let isClipped = v >= clipped;
               let sky = fdRing( data, w, h, x, y, isClipped ? 30 : 10, 3 );
               // A single hot pixel has dark neighbors.
               if ( v - sky < 7*noise || fdRing( data, w, h, x, y, 1 ) - sky < 0.15*(v - sky) )
                  continue;
               // The top of a wide glow is no star: the light goes on far outside.
               if ( !isClipped && sky - fdRing( data, w, h, x, y, 20, 3 ) > 0.25*(v - sky) )
                  continue;
               found.push( { x: x, y: y, height: v - sky, sky: sky, clipped: isClipped } );
            }
      }
   found.sort( ( a, b ) => b.height - a.height );

   // The noise of one star can make several peaks: keep the brightest of them.
   let taken = new Set, stars = [];
   for ( let s of found )
   {
      let center = fdCenter( data, w, h, s.x, s.y, s.sky, s.clipped ? 14 : 5 );
      if ( !center )
         continue;
      Object.assign( s, center );
      let gx = Math.floor( s.x/4 ), gy = Math.floor( s.y/4 ), double = false;
      for ( let j = -1; j <= 1; ++j )
         for ( let i = -1; i <= 1; ++i )
            double = double || taken.has( (gy + j)*w + gx + i );
      if ( double )
         continue;
      taken.add( gy*w + gx );
      stars.push( s );
   }
   return stars;
}

/*
 * Takes the stars out of an image, so that they are neither smoothed nor brightened.
 * The light around a star fills its place. data becomes the image without stars.
 * Returns the light of the stars, and a mask of their pixels.
 */
function fdLiftStarsOnce( data, w, h, width = 0 )
{
   let noise = fdNoise( data, w, h, 1 );
   let found = fdFindStars( data, w, h ), sizes = found.filter( s => !s.clipped ).map( s => s.halfWidth );
   if ( width == 0 )
      width = (sizes.length > 0) ? fdMedianOf( sizes ) : 2;
   let light = new Float32Array( w*h ), mask = new Uint8Array( w*h ), stars = [];
   let disk = ( s, action ) =>
   {
      let r = s.cover, cx = Math.round( s.x ), cy = Math.round( s.y );
      for ( let y = Math.max( 0, cy - r ); y <= Math.min( h - 1, cy + r ); ++y )
         for ( let x = Math.max( 0, cx - r ); x <= Math.min( w - 1, cx + r ); ++x )
            if ( (x - cx)*(x - cx) + (y - cy)*(y - cy) <= r*r )
               action( y*w + x, x, y );
   };
   for ( let s of found )
   {
      // A galaxy core or a knot of nebula is too wide for a star.
      if ( !s.clipped && s.halfWidth > Math.min( 5.5, 2*width ) )
         continue;
      // The star ends where its rings no longer get darker.
      // In nebula that gets darker outward, its brightness tells how far it can reach.
      let reach = 2*Math.max( width, s.halfWidth )*Math.sqrt( Math.sqrt( 2*s.height/noise ) );
      let r = Math.max( 3, Math.ceil( 2*s.halfWidth ) ), limit = s.clipped ? FD_MAX_COVER : Math.min( 25, reach );
      while ( r < limit && fdRing( data, w, h, s.x, s.y, r ) - fdRing( data, w, h, s.x, s.y, r + 3 ) > 0.5*noise )
         ++r;
      s.cover = r + 1;
      stars.push( s );
      disk( s, i => { mask[i] = 1; } );
   }

   const SECTORS = 8;
   let fills = stars.map( s =>
   {
      let points = [];
      for ( let k = 0; k < SECTORS; ++k )
      {
         let v = [];
         for ( let q = s.cover + 1; q <= s.cover + 12 && v.length < 40; ++q )
         {
            let n = Math.ceil( 2*Math.PI*q/SECTORS );
            for ( let m = 0; m < n; ++m )
            {
               let a = 2*Math.PI*(k + m/n)/SECTORS;
               let x = Math.round( s.x + q*Math.cos( a ) ), y = Math.round( s.y + q*Math.sin( a ) );
               if ( x >= 0 && y >= 0 && x < w && y < h && !mask[y*w + x] )
                  v.push( data[y*w + x] );
            }
         }
         let a = 2*Math.PI*(k + 0.5)/SECTORS;
         if ( v.length >= 5 )
            points.push( [s.x + (s.cover + 3)*Math.cos( a ), s.y + (s.cover + 3)*Math.sin( a ), fdMedianOf( v )] );
      }
      return points;
   } );
   let original = new Map;
   stars.forEach( s => disk( s, i => original.set( i, data[i] ) ) );
   stars.forEach( ( s, n ) =>
   {
      let points = fills[n];
      disk( s, ( i, x, y ) =>
      {
         let sum = 0, weights = 0;
         for ( let [px, py, v] of points )
         {
            let weight = 1/((x - px)*(x - px) + (y - py)*(y - py) + 1);
            sum += weight*v;
            weights += weight;
         }
         // In a dense cluster there may be nothing to learn from.
         data[i] = (weights > 0) ? sum/weights : s.sky;
      } );
   } );
   for ( let [i, v] of original )
      light[i] = v - data[i];
   // At its rim, a star is weaker than the noise. Only light that is clearly there is
   // kept; the rest counts as noise.
   // Starlight fades out toward the rim of its disk, so no edge can show there.
   let fade = new Map, soft = new Map;
   for ( let s of stars )
      disk( s, ( i, x, y ) =>
      {
         let d = Math.hypot( x - s.x, y - s.y )/s.cover;
         fade.set( i, Math.max( fade.get( i ) || 0, Math.min( 1, Math.max( 0, 2*(1 - d) ) ) ) );
      } );
   for ( let i of original.keys() )
   {
      let x = i % w, y = (i - x)/w, sum = 0, n = 0;
      for ( let b = Math.max( 0, y - 1 ); b <= Math.min( h - 1, y + 1 ); ++b )
         for ( let a = Math.max( 0, x - 1 ); a <= Math.min( w - 1, x + 1 ); ++a, ++n )
         {
            let k = b*w + a;
            sum += mask[k] ? original.get( k ) - data[k] : 0;
         }
      let t = Math.max( 0, Math.min( 1, (sum/n/noise - 0.7)/1.3 ) );
      // Read by the neighbors later on, so the weight goes to a map of its own.
      mask[i] = 1 + Math.round( 254*t*t*(3 - 2*t) );
      // The halo is smooth, so its grain is averaged out. The core stays as it is.
      let k = Math.max( 0, Math.min( 1, (sum/n/noise - 3)/12 ) );
      // A close companion can sit at the rim, so strong light does not fade.
      fade.set( i, Math.max( fade.get( i ), k ) );
      soft.set( i, k*(original.get( i ) - data[i]) + (1 - k)*sum/n );
   }
   for ( let i of original.keys() )
   {
      light[i] = soft.get( i )*fade.get( i )*(mask[i] - 1)/254;
      mask[i] = 1;
   }
   return { light: light, mask: mask, count: stars.length, width: width, stars: stars };
}

/*
 * Close groups and very faint stars leave sharp light behind that was not found as a star.
 * What stands far above the pixels around it goes to the stars too, else dark rings would
 * form around it. Single pixels far off are noise, and take the level around them.
 */
function fdLiftRest( data, all, w, h )
{
   const R = 5;
   let noise = fdNoise( data, w, h, 1 ), v = [], u = [];
   for ( let pass = 0; pass < 2; ++pass )
   {
      // Averaging a pixel with its neighbors lets a faint star stand out.
      let soft = fdSmooth( data, w, h, 1 ), near = fdSmooth( soft, w, h, 2 ), found = new Map, odd = new Map;
      let softNoise = Math.max( 1e-12, fdNoise( soft, w, h, 8 ) );
      for ( let y = 1; y < h - 1; ++y )
         for ( let x = 1, i = y*w + 1; x < w - 1; ++x, ++i )
         {
            let off = Math.abs( data[i] - near[i] ) > 3*noise;
            if ( !off && soft[i] - near[i] < 2.5*softNoise )
               continue;
            v.length = u.length = 0;
            for ( let b = Math.max( 0, y - R ); b <= Math.min( h - 1, y + R ); ++b )
               for ( let a = Math.max( 0, x - R ); a <= Math.min( w - 1, x + R ); ++a )
                  if ( Math.max( Math.abs( a - x ), Math.abs( b - y ) ) > 1 )
                  {
                     v.push( data[b*w + a] );
                     u.push( soft[b*w + a] );
                  }
            // Knotty nebula varies more than the noise does.
            let level = fdMedianOf( v ), spread = Math.max( noise, fdRobustSigma( v, level ) );
            let strong = data[i] - level > 5*spread;
            if ( strong || soft[i] - level > 5*Math.max( softNoise, fdRobustSigma( u, level ) ) )
            {
               for ( let b = y - 1; b <= y + 1; ++b )
                  for ( let a = x - 1; a <= x + 1; ++a )
                  {
                     let k = b*w + a;
                     if ( strong ? data[k] - level > 1.5*noise : !found.has( k ) && soft[k] > level )
                        found.set( k, [level, strong ? data[k] : soft[k]] );
                  }
            }
            else if ( Math.abs( data[i] - level ) > 3.3*spread )
               odd.set( i, level );
         }
      for ( let [i, level] of odd )
         data[i] = level;
      for ( let [i, [level, value]] of found )
      {
         all.light[i] += value - level;
         data[i] = level;
         all.mask[i] = 1;
      }
   }
}

/*
 * The haze around bright stars, from the optics or thin clouds, would be taken for nebula.
 * All stars of an image have the same haze, only stronger or weaker with their light. So
 * the typical haze is measured first, and each star is then given up to about that much of
 * the light around it. What is more than that is nebula.
 */
function fdLiftHalos( data, all, w, h )
{
   const STEP = 3, FAR = 120, RINGS = FAR/STEP;
   let noise = fdNoise( data, w, h, 1 );
   let ringsOf = s =>
   {
      // The middle of eight directions, so that nebula on one side does not count.
      return Array.from( { length: RINGS }, ( _, k ) =>
      {
         let sectors = [];
         for ( let q = 0; q < 8; ++q )
         {
            let v = [];
            for ( let r = k*STEP; r < (k + 1)*STEP; ++r )
               for ( let m = 0, n = Math.max( 1, Math.min( 12, Math.round( r*Math.PI/4 ) ) ); m < n; ++m )
               {
                  let a = 2*Math.PI*(q + (m + 0.5)/n)/8, x = Math.round( s.x + r*Math.cos( a ) ), y = Math.round( s.y + r*Math.sin( a ) );
                  if ( x >= 0 && y >= 0 && x < w && y < h )
                     v.push( data[y*w + x] );
               }
            if ( v.length > 0 )
               sectors.push( fdMedianOf( v ) );
         }
         return (sectors.length >= 4) ? fdMedianOf( sectors ) : NaN;
      } );
   };
   let measured = all.stars.filter( s => s.height > 200*noise ).slice( 0, 2000 ).map( s =>
   {
      let flux = 0, x0 = Math.round( s.x ), y0 = Math.round( s.y );
      for ( let y = Math.max( 0, y0 - s.cover ); y <= Math.min( h - 1, y0 + s.cover ); ++y )
         for ( let x = Math.max( 0, x0 - s.cover ); x <= Math.min( w - 1, x0 + s.cover ); ++x )
            flux += all.light[y*w + x];
      return { star: s, flux: flux, profile: ringsOf( s ) };
   } ).filter( m => m.flux > 0 && m.profile.every( v => !isNaN( v ) ) );
   if ( measured.length < 5 )
      return;

   // The typical haze for a star of light 1. The brightest stars show it best.
   let best = measured.slice().sort( ( a, b ) => b.flux - a.flux ).slice( 0, Math.max( 5, Math.min( 40, Math.round( measured.length/4 ) ) ) );
   let level = m => fdMedianOf( m.profile.slice( RINGS - 5 ) );
   let typical = Array.from( { length: RINGS }, ( _, k ) => fdMedianOf( best.map( m => (m.profile[k] - level( m ))/m.flux ) ) );
   for ( let k = RINGS - 2; k >= 0; --k )
      typical[k] = Math.max( 0, typical[k], typical[k + 1] );
   if ( !(typical[0] > 0) )
      return;

   measured.sort( ( a, b ) => b.flux - a.flux );
   for ( let { star: s, flux } of measured )
   {
      // The haze ends where it is far below the noise.
      let end = 0;
      while ( end < RINGS && typical[end]*flux > 0.04*noise )
         ++end;
      if ( end < 2 )
         continue;
      // Measured again, because the haze of a brighter star beside it is gone by now.
      let profile = ringsOf( s ), outside = fdMedianOf( profile.slice( Math.min( end, RINGS - 4 ), Math.min( end, RINGS - 4 ) + 4 ) );
      let haze = profile.map( ( v, k ) => (k < end) ? Math.max( 0, Math.min( 2.5*typical[k]*flux, v - outside ) ) : 0 );
      let r = end*STEP, x0 = Math.round( s.x ), y0 = Math.round( s.y );
      for ( let y = Math.max( 0, y0 - r ); y <= Math.min( h - 1, y0 + r ); ++y )
         for ( let x = Math.max( 0, x0 - r ); x <= Math.min( w - 1, x0 + r ); ++x )
         {
            let k = Math.max( 0, Math.hypot( x - s.x, y - s.y )/STEP - 0.5 ), i = Math.floor( k );
            if ( i >= RINGS - 1 )
               continue;
            let v = haze[i] + (k - i)*(haze[i + 1] - haze[i]);
            data[y*w + x] -= v;
            all.light[y*w + x] += v;
         }
   }
}

// A star close to a brighter one is only found once that one is gone, so this is repeated.
function fdLiftStars( data, w, h )
{
   let all = fdLiftStarsOnce( data, w, h );
   for ( let pass = 0, more = all; pass < 3 && more.count > 0; ++pass )
   {
      // Few stars are left by now, so the width comes from the first time.
      more = fdLiftStarsOnce( data, w, h, all.width );
      for ( let i = 0; i < data.length; ++i )
         if ( more.mask[i] )
         {
            all.light[i] += more.light[i];
            all.mask[i] = 1;
         }
      all.count += more.count;
   }
   fdLiftRest( data, all, w, h );
   fdLiftHalos( data, all, w, h );
   return all;
}

// ----------------------------------------------------------------------------
// Layers
// ----------------------------------------------------------------------------

function fdMirror( i, n )
{
   i = (i < 0) ? -i : i;
   i = (i >= n) ? 2*n - 2 - i : i;
   return Math.max( 0, Math.min( n - 1, i ) );
}

// Smooths an image. Each step doubles the size of the structures that vanish.
function fdSmooth( data, w, h, step )
{
   let t = new Float32Array( w*h ), out = new Float32Array( w*h );
   for ( let y = 0; y < h; ++y )
   {
      let r = y*w, edge = Math.min( w, 2*step );
      let mirrored = x => (data[r + fdMirror( x - 2*step, w )] + data[r + fdMirror( x + 2*step, w )])/16 +
                          (data[r + fdMirror( x - step, w )] + data[r + fdMirror( x + step, w )])/4 + 0.375*data[r + x];
      for ( let x = 0; x < edge; ++x )
         t[r + x] = mirrored( x );
      for ( let i = r + edge, end = r + w - edge; i < end; ++i )
         t[i] = (data[i - 2*step] + data[i + 2*step])/16 + (data[i - step] + data[i + step])/4 + 0.375*data[i];
      for ( let x = Math.max( edge, w - edge ); x < w; ++x )
         t[r + x] = mirrored( x );
   }
   for ( let y = 0; y < h; ++y )
   {
      let a = fdMirror( y - 2*step, h )*w, b = fdMirror( y - step, h )*w, c = y*w;
      let d = fdMirror( y + step, h )*w, e = fdMirror( y + 2*step, h )*w;
      for ( let x = 0; x < w; ++x )
         out[c + x] = (t[a + x] + t[e + x])/16 + (t[b + x] + t[d + x])/4 + 0.375*t[c + x];
   }
   return out;
}

// The number of layers that fit into an image.
function fdLayerCount( w, h )
{
   let n = FD_LAYER_NOISE.length;
   while ( n > FD_FINE && 4*(1 << (n - 1)) >= Math.min( w, h )/2 )
      --n;
   return n;
}

// The noise of a layer in each block, from its pixels outside of the stars. NaN where
// stars leave too few of them.
function fdBlockNoise( layer, mask, w, h )
{
   let bw = Math.ceil( w/FD_BLOCK ), bh = Math.ceil( h/FD_BLOCK );
   let out = new Float64Array( bw*bh ), v = new Float64Array( FD_BLOCK*FD_BLOCK );
   for ( let j = 0, k = 0; j < bh; ++j )
      for ( let i = 0; i < bw; ++i, ++k )
      {
         let n = 0;
         for ( let y = j*FD_BLOCK; y < Math.min( h, (j + 1)*FD_BLOCK ); ++y )
            for ( let x = i*FD_BLOCK; x < Math.min( w, (i + 1)*FD_BLOCK ); ++x )
               if ( !mask[y*w + x] )
                  v[n++] = Math.abs( layer[y*w + x] );
         out[k] = (n >= 150) ? 1.4826*fdMedianIn( v, n ) : NaN;
      }
   return { width: bw, height: bh, data: out };
}

/*
 * How noisy each place is, relative to the whole image. Bright nebula is noisier than
 * the sky, and so are the edges of a stack, where fewer frames overlap.
 */
function fdNoiseMap( blocks )
{
   let { width: w, height: h, data } = blocks, typical = fdMedianOf( data.filter( v => v > 0 ) ) || 1e-9;
   let out = new Float32Array( w*h );
   for ( let y = 0; y < h; ++y )
      for ( let x = 0; x < w; ++x )
      {
         let near = [];
         for ( let j = Math.max( 0, y - 1 ); j <= Math.min( h - 1, y + 1 ); ++j )
            for ( let i = Math.max( 0, x - 1 ); i <= Math.min( w - 1, x + 1 ); ++i )
               if ( data[j*w + i] >= 0 )
                  near.push( data[j*w + i] );
         out[y*w + x] = (near.length > 0) ? Math.max( 0.05, fdMedianOf( near )/typical ) : 1;
      }
   return { width: w, height: h, data: out, typical: typical };
}

// Calls action( pixel, value ) for all pixels, with the map interpolated between blocks.
// block is the side of a block; ox and oy are the position of the first pixel in the image.
function fdEachWithMap( map, w, h, action, block = FD_BLOCK, ox = 0, oy = 0 )
{
   let d = map.data, last = map.width - 1;
   let left = new Int32Array( w ), part = new Float64Array( w );
   for ( let x = 0; x < w; ++x )
   {
      let u = Math.max( 0, Math.min( last, (x + ox + 0.5)/block - 0.5 ) );
      left[x] = Math.min( Math.max( 0, last - 1 ), Math.floor( u ) );
      part[x] = u - left[x];
   }
   let right = Math.min( 1, last );
   for ( let y = 0, k = 0; y < h; ++y )
   {
      let v = Math.max( 0, Math.min( map.height - 1, (y + oy + 0.5)/block - 0.5 ) );
      let j = Math.floor( v ), a = j*map.width, b = Math.min( map.height - 1, j + 1 )*map.width;
      v -= j;
      for ( let x = 0; x < w; ++x, ++k )
      {
         let i = left[x], u = part[x];
         action( k, (1 - v)*((1 - u)*d[a + i] + u*d[a + i + right]) + v*((1 - u)*d[b + i] + u*d[b + i + right]) );
      }
   }
}

// Reduces an image: each cell of 4 x 4 pixels becomes one.
function fdReduce( data, w, h )
{
   let rw = Math.ceil( w/FD_REDUCE ), rh = Math.ceil( h/FD_REDUCE );
   let out = new Float32Array( rw*rh ), count = new Uint8Array( rw*rh );
   for ( let y = 0, i = 0; y < h; ++y )
      for ( let x = 0, row = Math.floor( y/FD_REDUCE )*rw; x < w; ++x, ++i )
      {
         let k = row + Math.floor( x/FD_REDUCE );
         out[k] += data[i];
         ++count[k];
      }
   for ( let k = 0; k < out.length; ++k )
      out[k] /= count[k];
   return { data: out, width: rw, height: rh };
}

// Part of an image, enlarged from the reduced one with smooth (cubic) interpolation.
function fdEnlarge( reduced, x0, y0, width, height )
{
   let { data, width: rw, height: rh } = reduced, near = ( i, n ) => Math.max( 0, Math.min( n - 1, i ) );
   let weights = Array.from( { length: FD_REDUCE }, ( _, k ) =>
   {
      let u = (k + 0.5)/FD_REDUCE + ((k + 0.5 < FD_REDUCE/2) ? 0.5 : -0.5);
      return [((2 - u)*u - 1)*u/2, ((3*u - 5)*u*u + 2)/2, ((4 - 3*u)*u + 1)*u/2, (u - 1)*u*u/2];
   } );
   let first = v => Math.floor( v/FD_REDUCE ) - ((v % FD_REDUCE + 0.5 < FD_REDUCE/2) ? 2 : 1);
   let top = first( y0 ), rows = first( y0 + height - 1 ) + 4 - top;
   let wide = new Float32Array( rows*width );
   for ( let j = 0; j < rows; ++j )
   {
      let row = near( top + j, rh )*rw;
      for ( let x = 0; x < width; ++x )
      {
         let q = weights[(x0 + x) % FD_REDUCE], i = first( x0 + x );
         wide[j*width + x] = q[0]*data[row + near( i, rw )] + q[1]*data[row + near( i + 1, rw )] +
                             q[2]*data[row + near( i + 2, rw )] + q[3]*data[row + near( i + 3, rw )];
      }
   }
   let out = new Float32Array( width*height );
   for ( let y = 0, i = 0; y < height; ++y )
   {
      let q = weights[(y0 + y) % FD_REDUCE], a = (first( y0 + y ) - top)*width;
      for ( let x = 0; x < width; ++x, ++i, ++a )
         out[i] = q[0]*wide[a] + q[1]*wide[a + width] + q[2]*wide[a + 2*width] + q[3]*wide[a + 3*width];
   }
   return out;
}

// The value of a reduced image at a pixel of the full one.
function fdReducedAt( reduced, x, y )
{
   let { data, width: w, height: h } = reduced;
   let u = Math.max( 0, Math.min( w - 1, (x + 0.5)/FD_REDUCE - 0.5 ) ), v = Math.max( 0, Math.min( h - 1, (y + 0.5)/FD_REDUCE - 0.5 ) );
   let i = Math.floor( u ), j = Math.floor( v ), a = j*w, b = Math.min( h - 1, j + 1 )*w, i1 = Math.min( w - 1, i + 1 );
   u -= i;
   v -= j;
   return (1 - v)*((1 - u)*data[a + i] + u*data[a + i1]) + v*((1 - u)*data[b + i] + u*data[b + i1]);
}

/*
 * The noise of a large layer, measured in its quietest places. Pure noise is about as
 * strong everywhere, while nebula leaves some places free. wide is the strength of the
 * layer, averaged over an area, as a reduced image.
 */
function fdQuietNoise( wide, map, w, h )
{
   let sample = [], stride = Math.max( 1, Math.floor( w*h/50000 ) ), block = FD_BLOCK/FD_REDUCE;
   for ( let i = 0; i < w*h; i += stride )
   {
      let x = i % w, k = Math.floor( (i - x)/w/block )*map.width + Math.floor( x/block );
      sample.push( Math.max( 0, wide[i] )/(map.data[k]*map.data[k]) );
   }
   // The strength of pure noise varies too; 1.2 makes up for taking a low value.
   return 1.2*Math.sqrt( fdPercentile( sample, 0.2 ) );
}

/*
 * Measures the noise of each layer in the whole image, once. No adjustment changes it.
 * grain is what the noise of the pixels alone gives, measured includes the bumps, and maps
 * tell how noisy each place is. The part stacks, if any, have told all this before.
 *
 * Also keeps the reduced image, which is what the sharp layers leave over.
 */
function fdMeasureNoise( channel, w, h )
{
   let data = channel.starless, mask = channel.mask, known = channel.known;
   let map = null, quiet = null, grain = [], measured = [], maps = [], excess = 1, from = data;
   for ( let j = 0; j < FD_SHARP; ++j )
   {
      let next = fdSmooth( from, w, h, 1 << j );
      if ( !known )
      {
         let layer = new Float32Array( w*h );
         for ( let i = 0; i < layer.length; ++i )
            layer[i] = from[i] - next[i];
         let blocks = fdBlockNoise( layer, mask, w, h ), sigma;
         if ( j == 0 )
         {
            map = fdNoiseMap( blocks );
            sigma = map.typical;
            // The darker half of the image tells the noise of the other layers, because
            // the structures of a nebula look like noise there.
            let level = fdBlockLevels( data, w, h, FD_BLOCK ), middle = fdMedianOf( level );
            quiet = level.map( v => v <= middle );
         }
         else
         {
            // Aligning the frames spreads the noise of a pixel to its neighbors, so
            // there is more noise in these layers than single pixels would tell.
            let expected = grain[j - 1]*FD_LAYER_NOISE[j]/FD_LAYER_NOISE[j - 1], ratios = [];
            blocks.data.forEach( ( v, k ) => { if ( v > 0 && quiet[k] ) ratios.push( v/map.data[k] ); } );
            sigma = Math.max( expected, Math.min( 4*expected, (ratios.length > 0) ? fdMedianOf( ratios ) : 0 ) );
         }
         grain.push( sigma );
         measured.push( sigma );
         maps.push( map );
      }
      from = next;
   }
   let low = fdReduce( from, w, h );
   if ( known )
      ({ grain, measured, maps, excess } = known);
   else
      for ( let j = FD_SHARP, layers = fdLayerCount( w, h ), rest = low.data; j < layers; ++j )
      {
         // The bumps: noise of large areas beyond that of the pixels. The largest layers
         // hold too few bumps to measure, and nebula would count as noise in them.
         let expected = grain[FD_SHARP - 1]*FD_LAYER_NOISE[j]/FD_LAYER_NOISE[FD_SHARP - 1];
         if ( j <= 4 )
         {
            let step = (1 << j)/FD_REDUCE, next = fdSmooth( rest, low.width, low.height, step );
            let power = rest.map( ( v, i ) => (v - next[i])*(v - next[i]) );
            let wide = fdSmooth( fdSmooth( power, low.width, low.height, step ), low.width, low.height, 2*step );
            excess = Math.max( excess, Math.min( 8, fdQuietNoise( wide, map, low.width, low.height )/Math.max( 1e-12, expected ) ) );
            rest = next;
         }
         grain.push( expected );
         measured.push( expected*excess );
         maps.push( map );
      }
   channel.noise = { grain: grain, measured: measured, maps: maps };
   channel.excess = excess;
   channel.pixelNoise = Math.max( 1e-12, grain[0]/FD_LAYER_NOISE[0] );
   channel.low = low;
}

/*
 * The first pass over some layers. In each layer, the strength around a pixel is compared
 * with that of pure noise, in a small area for sharp detail and in a larger one for weak
 * but extended light. Where neither is stronger than the noise, the layer is left out
 * there, so the pixel gets the smooth light of the larger layers.
 *
 * layers comes from fdLayers. place is { block, x, y }: the side of the
 * blocks of the maps, and the position of the data in the image. Returns the sum of what
 * is kept.
 */
function fdFirstPass( layers, w, h, place, caution )
{
   let pixels = w*h, sum = new Float32Array( pixels );
   let small = 1 + 1.5*caution, large = 1 + 0.35*caution;
   for ( let { step, sigma, map, layer } of layers )
   {
      let power = new Float32Array( pixels );
      for ( let i = 0; i < pixels; ++i )
         power[i] = layer[i]*layer[i];
      let near = fdSmooth( power, w, h, step ), wide = fdSmooth( near, w, h, 2*step );
      fdEachWithMap( map, w, h, ( i, relative ) =>
      {
         let noise = sigma*relative;
         noise *= noise;
         let keep = Math.max( 1 - small*noise/near[i], 1 - large*noise/wide[i] );
         near[i] = (keep > 0) ? keep : 0;
      }, place.block, place.x, place.y );
      let keep = fdSmooth( near, w, h, step );
      for ( let i = 0; i < pixels; ++i )
         sum[i] += keep[i]*layer[i];
   }
   return sum;
}

const FD_TURNS = 128;       // the directions that are told apart, in half a turn
const FD_CLEAR = 64;        // the degrees of how clear a direction is
const FD_REACH = 6;     // how far to average along a wisp, in steps of the layer

/*
 * The direction in which the light changes least, for each cell of an image: that of
 * the wisps and edges there. For each cell: offsets of the pixels along it, their
 * weights, and how much averaging them lowers the noise. Without a clear direction,
 * only the pixel itself counts.
 */
function fdDirections( model, w, h, step )
{
   let cell = Math.max( 4, step ), cw = Math.ceil( w/cell ), ch = Math.ceil( h/cell );
   let xx = new Float32Array( cw*ch ), yy = new Float32Array( cw*ch ), xy = new Float32Array( cw*ch );
   for ( let y = 1; y < h - 1; ++y )
      for ( let x = 1, row = Math.floor( y/cell )*cw; x < w - 1; ++x )
      {
         let i = y*w + x, k = row + Math.floor( x/cell );
         let dx = model[i + 1] - model[i - 1], dy = model[i + w] - model[i - w];
         xx[k] += dx*dx;
         yy[k] += dy*dy;
         xy[k] += dx*dy;
      }
   let spread = Math.max( 1, Math.round( 2*step/cell ) );
   [xx, yy, xy] = [xx, yy, xy].map( a => fdSmooth( fdSmooth( a, cw, ch, spread ), cw, ch, 2*spread ) );
   let path = new Uint16Array( cw*ch );
   for ( let k = 0; k < path.length; ++k )
   {
      let d = xx[k] - yy[k], total = xx[k] + yy[k];
      let clear = (total > 0) ? Math.min( 1, Math.hypot( d, 2*xy[k] )/total ) : 0;
      let turn = 0.5*Math.atan2( 2*xy[k], d )/Math.PI + 0.5;
      path[k] = Math.round( clear*(FD_CLEAR - 1) )*FD_TURNS + Math.round( turn*FD_TURNS ) % FD_TURNS;
   }
   return { cell: cell, width: cw, step: step, path: path };
}

/*
 * All ways to average along a wisp: where to look, in steps, and with what weight. gain
 * tells what is left of the noise. Without a clear direction, a pixel stays as it is.
 */
let fdPathList = null;
let fdOffsets = new Map;    // the same as offsets of pixels, by image width and step
function fdPaths()
{
   if ( fdPathList )
      return fdPathList;
   fdPathList = [];
   for ( let c = 0; c < FD_CLEAR; ++c )
      for ( let a = 0; a < FD_TURNS; ++a )
      {
         let clear = c/(FD_CLEAR - 1), angle = Math.PI*a/FD_TURNS;
         let width = 0.7*FD_REACH*FD_REACH*Math.max( 0.02, clear*clear ), points = [], sum = 0;
         for ( let r = -FD_REACH; r <= FD_REACH; ++r )
         {
            let weight = Math.exp( -r*r/width );
            sum += weight;
            points.push( { x: r*Math.cos( angle ), y: r*Math.sin( angle ), weight: weight } );
         }
         points.forEach( p => { p.weight /= sum; } );
         points = points.filter( p => p.weight > 0.003 );
         fdPathList.push( { points: points, weights: Float64Array.from( points, p => p.weight ), gain: 1/Math.max( 1, 0.8*sum ), own: 1/sum } );
      }
   return fdPathList;
}

// Averages a layer along the wisps. Returns it with what is left of the noise per pixel,
// and the weight of the pixel itself.
function fdFollow( layer, directions, w, h )
{
   let { cell, width, step, path } = directions, out = new Float32Array( w*h ), left = new Float32Array( w*h ), own = new Float32Array( w*h );
   let paths = fdPaths(), reach = FD_REACH*step, key = w + " " + step;
   if ( !fdOffsets.has( key ) )
      fdOffsets.set( key, paths.map( p => Int32Array.from( p.points, q => Math.round( q.y*step )*w + Math.round( q.x*step ) ) ) );
   let ways = fdOffsets.get( key );
   for ( let top = 0, k = 0; top < h; top += cell )
      for ( let start = 0; start < w; start += cell, ++k )
      {
         let { points, weights, gain, own: center } = paths[path[k]], offsets = ways[path[k]], count = offsets.length;
         let bottom = Math.min( h, top + cell ), end = Math.min( w, start + cell );
         let inside = top >= reach && start >= reach && bottom + reach <= h && end + reach <= w;
         for ( let y = top; y < bottom; ++y )
            for ( let x = start, i = y*w + x; x < end; ++x, ++i )
            {
               let sum = 0;
               if ( inside )
                  for ( let q = 0; q < count; ++q )
                     sum += weights[q]*layer[i + offsets[q]];
               else
                  for ( let p of points )
                     sum += p.weight*layer[fdMirror( y + Math.round( p.y*step ), h )*w + fdMirror( x + Math.round( p.x*step ), w )];
               out[i] = sum;
               left[i] = gain;
               own[i] = center;
            }
      }
   return { layer: out, gain: left, own: own };
}

/*
 * The second pass. The first clean image is the model of what should be at each place:
 * how strong each layer is there, and where its wisps run. The layers of the noisy
 * image are averaged along the wisps and weighted by the strength in the model.
 *
 * Returns the sum of what is kept, and what the first of the layers adds to it.
 */
function fdSecondPass( layers, model, w, h, place, caution )
{
   let pixels = w*h, sum = new Float32Array( pixels ), first = null;
   for ( let { step, sigma, map, layer, follow } of layers )
   {
      let smoothModel = fdSmooth( model, w, h, step ), power = new Float32Array( pixels );
      for ( let i = 0; i < pixels; ++i )
      {
         let v = model[i] - smoothModel[i];
         power[i] = v*v;
      }
      power = fdSmooth( power, w, h, step );
      // The largest structures are smooth: following them gains nothing.
      let along = follow ? fdFollow( layer, fdDirections( smoothModel, w, h, step ), w, h ) : null, change = null;
      if ( along )
      {
         // Averaging lowers the noise, but blurs detail that varies along the way.
         change = new Float32Array( pixels );
         for ( let i = 0; i < pixels; ++i )
         {
            let v = layer[i] - along.layer[i];
            change[i] = v*v;
         }
         change = fdSmooth( change, w, h, step );
      }
      let variance = sigma*sigma;
      fdEachWithMap( map, w, h, ( i, relative ) =>
      {
         let n = variance*relative*relative, v = layer[i];
         if ( along )
         {
            // The mix of the pixel and the average with the smallest error. Where the two
            // differ by clearly more than noise explains, there is detail, and the pixel counts.
            let free = n*(1 - along.own[i]), mix = free/Math.max( 1e-30, change[i]/1.5, n*(1 + along.gain[i] - 2*along.own[i]) );
            mix = Math.min( 1, mix );
            v += mix*(along.layer[i] - v);
            n = Math.max( n*along.gain[i], n - mix*free );
         }
         sum[i] += v*power[i]/(power[i] + 0.5*caution*n);
      }, place.block, place.x, place.y );
      if ( !first )
         first = sum.slice();
      model = smoothModel;
   }
   return { sum: sum, first: first };
}

// The strength of the noise in some layers.
function fdSigmas( channel, from, to, settings )
{
   let { grain, measured } = channel.noise;
   return grain.map( ( s, j ) => Math.max( 1e-12, s + settings.bumps*(measured[j] - s) ) ).slice( from, to );
}

// Splits an image into some layers, with their noise. Those from FD_SHARP on count in
// reduced pixels. rest is what is larger than the layers.
function fdLayers( channel, data, w, h, from, to, settings )
{
   let layers = fdSigmas( channel, from, to, settings ).map( ( sigma, k ) =>
   {
      let j = from + k, step = (1 << j)/((from >= FD_SHARP) ? FD_REDUCE : 1), next = fdSmooth( data, w, h, step );
      let layer = data.map( ( v, i ) => v - next[i] );
      data = next;
      return { step: step, sigma: sigma, map: channel.noise.maps[j], follow: j <= FD_FINE, layer: layer };
   } );
   return { layers: layers, rest: data };
}

// The largest value within a distance, in a row or column of an image.
function fdSpread( data, out, first, stride, n, reach, sign )
{
   let queue = new Int32Array( n ), head = 0, tail = 0;
   for ( let i = 0; i < n + reach; ++i )
   {
      if ( i < n )
      {
         let v = sign*data[first + i*stride];
         while ( tail > head && sign*data[first + queue[tail - 1]*stride] <= v )
            --tail;
         queue[tail++] = i;
      }
      if ( i >= reach )
      {
         while ( queue[head] < i - 2*reach )
            ++head;
         out[first + (i - reach)*stride] = data[first + queue[head]*stride];
      }
   }
}

/*
 * How far each place is below the light on both sides of it. This tells the dark lanes and
 * holes in a nebula from the sky beside it, which has light on one side only.
 */
function fdLanes( data, w, h )
{
   let reach = Math.max( 4, Math.round( Math.min( FD_LANE, w/8, h/8 ) ) ), a = data, b;
   for ( let sign of [1, -1] )
   {
      b = new Float32Array( w*h );
      for ( let y = 0; y < h; ++y )
         fdSpread( a, b, y*w, 1, w, reach, sign );
      a = b;
      b = new Float32Array( w*h );
      for ( let x = 0; x < w; ++x )
         fdSpread( a, b, x, w, h, reach, sign );
      a = b;
   }
   // Softened, but not beyond the edge of the nebula.
   return fdSmooth( fdSmooth( a, w, h, 2 ), w, h, 4 ).map( ( v, i ) => Math.max( 0, Math.min( v, a[i] ) - data[i] ) );
}

/*
 * Separates light from noise in the large layers, for the whole image. That is quick,
 * because it works on the reduced image. The sharp layers follow tile by tile, where
 * they are needed (fdFinishTiles).
 */
function fdFindDetail( channel, w, h, settings )
{
   if ( !channel.noise )
      fdMeasureNoise( channel, w, h );
   let { data, width: rw, height: rh } = channel.low;
   let { layers, rest } = fdLayers( channel, data, rw, rh, FD_SHARP, Infinity, settings ), place = { block: FD_BLOCK/FD_REDUCE, x: 0, y: 0 };
   let sum = fdFirstPass( layers, rw, rh, place, settings.caution ), result = null;
   // A better model finds more wisps, so the second pass is done twice.
   for ( let pass = 0; pass < 2; ++pass )
   {
      let model = (result ? result.sum : sum).map( ( v, i ) => v + rest[i] );
      result = fdSecondPass( layers, model, rw, rh, place, settings.caution );
   }
   let clean = result.sum.map( ( v, i ) => v + rest[i] ), smooth = clean.map( ( v, i ) => v - result.first[i] );
   channel.lowClean = { data: clean, width: rw, height: rh };
   channel.lowSmooth = { data: smooth, width: rw, height: rh };
   // The wide glow, without the structures.
   let glow = clean;
   for ( let step = 1; step <= Math.min( FD_GLOW, rw/8, rh/8 ); step *= 2 )
      glow = fdSmooth( glow, rw, rh, step );
   channel.lowGlow = { data: glow, width: rw, height: rh };
   channel.lowLanes = { data: fdLanes( smooth, rw, rh ), width: rw, height: rh };

   channel.largeNoise = Math.max( 1e-9, Math.hypot( ...fdSigmas( channel, FD_FINE, Infinity, settings ) ) );
   let levels = fdBlockLevels( smooth, rw, rh, FD_BLOCK/FD_REDUCE );
   channel.sky = fdPercentile( levels, 0.1 );
   channel.top = Math.max( fdPercentile( levels, 0.995 ) - channel.sky, 10*channel.largeNoise );
   let real = levels.filter( v => v - channel.sky > 6*channel.largeNoise ).length;
   channel.area = real/levels.length;

   // clean and smooth are at full size. done tells which tiles of them are valid.
   if ( !channel.clean )
   {
      channel.clean = new Float32Array( w*h );
      channel.smooth = new Float32Array( w*h );
   }
   channel.done = new Uint8Array( Math.ceil( w/FD_TILE )*Math.ceil( h/FD_TILE ) );
}

// The tiles of a region that are not calculated yet: [{ x, y, index }].
function fdMissingTiles( channel, w, region )
{
   let columns = Math.ceil( w/FD_TILE ), tiles = [];
   for ( let y = Math.floor( region.y0/FD_TILE ); y*FD_TILE < region.y1; ++y )
      for ( let x = Math.floor( region.x0/FD_TILE ); x*FD_TILE < region.x1; ++x )
         if ( !channel.done[y*columns + x] )
            tiles.push( { x: x*FD_TILE, y: y*FD_TILE, index: y*columns + x } );
   return tiles;
}

// Adds the sharp layers to the large ones in a tile. The pixels around the tile take part,
// so that tiles join without seams and are the same whenever they are calculated.
function fdFinishTile( channel, w, h, settings, tile )
{
   let x0 = Math.max( 0, tile.x - FD_MARGIN ), y0 = Math.max( 0, tile.y - FD_MARGIN );
   let tw = Math.min( w, tile.x + FD_TILE + FD_MARGIN ) - x0, th = Math.min( h, tile.y + FD_TILE + FD_MARGIN ) - y0;
   let data = new Float32Array( tw*th );
   for ( let y = 0; y < th; ++y )
      data.set( channel.starless.subarray( (y0 + y)*w + x0, (y0 + y)*w + x0 + tw ), y*tw );
   let large = fdEnlarge( channel.lowClean, x0, y0, tw, th ), smooth = fdEnlarge( channel.lowSmooth, x0, y0, tw, th );
   let { layers } = fdLayers( channel, data, tw, th, 0, FD_SHARP, settings ), place = { block: FD_BLOCK, x: x0, y: y0 };
   let sum = fdFirstPass( layers, tw, th, place, settings.caution );
   for ( let pass = 0; pass < 2; ++pass )
   {
      for ( let i = 0; i < sum.length; ++i )
         sum[i] += large[i];
      sum = fdSecondPass( layers, sum, tw, th, place, settings.caution ).sum;
   }
   let xEnd = Math.min( w, tile.x + FD_TILE ), yEnd = Math.min( h, tile.y + FD_TILE );
   for ( let y = tile.y; y < yEnd; ++y )
      for ( let x = tile.x, i = y*w + x, k = (y - y0)*tw + x - x0; x < xEnd; ++x, ++i, ++k )
      {
         channel.clean[i] = large[k] + sum[k];
         channel.smooth[i] = smooth[k];
      }
   channel.done[tile.index] = 1;
}

// Calculates what is missing in a region. progress is called with the share that is done.
function fdFinishTiles( channels, w, h, settings, region, progress = () => {} )
{
   let work = [];
   for ( let channel of channels )
      for ( let tile of fdMissingTiles( channel, w, region ) )
         work.push( [channel, tile] );
   work.forEach( ( [channel, tile], i ) =>
   {
      fdFinishTile( channel, w, h, settings, tile );
      progress( (i + 1)/work.length );
   } );
}

// ----------------------------------------------------------------------------
// Part stacks: two or four stacks, each from other frames
// ----------------------------------------------------------------------------

// The scale that brings the light of image b to that of image a. Throws if the stars of
// the images are not in the same place.
function fdMatchHalves( a, b, w, h )
{
   let light = ( data, s ) =>
   {
      let x0 = Math.round( s.x ), y0 = Math.round( s.y ), sum = 0;
      for ( let y = y0 - 1; y <= y0 + 1; ++y )
         for ( let x = x0 - 1; x <= x0 + 1; ++x )
            sum += data[y*w + x];
      return sum/9 - fdRing( data, w, h, s.x, s.y, 10, 3 );
   };
   let stars = fdFindStars( a, w, h ).filter( s => !s.clipped && s.x > 2 && s.y > 2 && s.x < w - 3 && s.y < h - 3 ).slice( 0, 500 );
   // Without stars there is nothing to compare: take the scales as equal.
   if ( stars.length < 20 )
      return 1;
   let ratios = stars.map( s => light( b, s )/Math.max( 1e-12, light( a, s ) ) ), ratio = fdMedianOf( ratios );
   let agree = ratios.filter( r => Math.abs( r - ratio ) < 0.4*ratio ).length;
   if ( !(ratio > 0.2 && ratio < 5) || agree < 0.5*ratios.length )
      throw new Error( "The stars of the part stacks are not in the same place. Align all of them to the same reference with " +
                       "StarAlignment, and stack them without cropping." );
   return 1/ratio;
}

// Takes what only one of the part stacks shows, such as satellites and hot pixels, out of
// a difference. It is far stronger than the noise around it.
function fdDropOutliers( difference, mask, w, h )
{
   // Without the stars, slow changes and the offset between the stacks.
   let filled = difference.slice();
   fdFillMasked( filled, mask, w, h );
   let smooth = fdSmooth( filled, w, h, 1 ), large = smooth;
   for ( let step = 2; step <= 16; step *= 2 )
      large = fdSmooth( large, w, h, step );
   for ( let i = 0; i < smooth.length; ++i )
      smooth[i] -= large[i];
   let blocks = fdBlockNoise( smooth, mask, w, h ), map = fdNoiseMap( blocks );
   let bad = [];
   fdEachWithMap( map, w, h, ( i, relative ) =>
   {
      if ( Math.abs( smooth[i] ) > 6*map.typical*relative )
         bad.push( i );
   } );
   const R = 4;
   for ( let i of bad )
   {
      let x = i % w, y = (i - x)/w;
      for ( let b = Math.max( 0, y - R ); b <= Math.min( h - 1, y + R ); ++b )
         for ( let a = Math.max( 0, x - R ); a <= Math.min( w - 1, x + R ); ++a )
            mask[b*w + a] = 1;
   }
}

// Gives the masked pixels the level of their surroundings, so that they add no noise.
function fdFillMasked( data, mask, w, h )
{
   let bw = Math.ceil( w/FD_BLOCK ), bh = Math.ceil( h/FD_BLOCK ), levels = new Float64Array( bw*bh );
   for ( let j = 0, k = 0; j < bh; ++j )
      for ( let i = 0; i < bw; ++i, ++k )
      {
         let v = [];
         for ( let y = j*FD_BLOCK; y < Math.min( h, (j + 1)*FD_BLOCK ); ++y )
            for ( let x = i*FD_BLOCK; x < Math.min( w, (i + 1)*FD_BLOCK ); ++x )
               if ( !mask[y*w + x] )
                  v.push( data[y*w + x] );
         levels[k] = (v.length >= 50) ? fdMedianOf( v ) : NaN;
      }
   let known = levels.filter( v => !isNaN( v ) ), middle = (known.length > 0) ? fdMedianOf( known ) : 0;
   fdEachWithMap( { width: bw, height: bh, data: levels.map( v => isNaN( v ) ? middle : v ) }, w, h, ( i, level ) =>
   {
      if ( mask[i] )
         data[i] = level;
   } );
}

/*
 * The noise of each layer and place, from two or four stacks of different frames. The real
 * light is the same in all, so their scaled differences are noise alone, as strong as the
 * noise of the full stack. That also holds inside of the nebula and for bumps of any size.
 *
 * Also tells how much of the light at each place repeats in all of them (trust, from 0 to 1).
 */
function fdKnownNoise( channel, stacks, w, h )
{
   let pixels = w*h, layers = fdLayerCount( w, h ), count = stacks.length;
   let scales = stacks.map( ( s, k ) => (k == 0) ? 1 : fdMatchHalves( stacks[0], s, w, h ) );
   let mean = new Float32Array( pixels );
   // Each row of signs takes one half of the stacks from the other half. The rows are
   // independent of each other: four stacks tell the noise three times, two stacks once.
   let signs = (count == 4) ? [[1, 1, -1, -1], [1, -1, 1, -1], [1, -1, -1, 1]] : [[1, -1]];
   let differences = signs.map( () => new Float32Array( pixels ) );
   stacks.forEach( ( s, k ) =>
   {
      let scale = scales[k]/count;
      for ( let i = 0; i < pixels; ++i )
         mean[i] += scale*s[i];
      signs.forEach( ( row, n ) =>
      {
         for ( let i = 0, d = differences[n], f = row[k]*scale; i < pixels; ++i )
            d[i] += f*s[i];
      } );
   } );
   // Stars differ a little with the seeing of the frames. The image itself may have no stars.
   let mask = fdLiftStars( mean, w, h ).mask;
   for ( let i = 0; i < pixels; ++i )
      mask[i] |= channel.mask[i];
   differences.forEach( d => fdDropOutliers( d, mask, w, h ) );
   differences.forEach( d => fdFillMasked( d, mask, w, h ) );

   let sigmas = [], maps = [], match = 1, shared = null, total = null;
   let from = differences, light = channel.starless, lw = w, lh = h, block = FD_BLOCK;
   for ( let j = 0; j < layers; ++j )
   {
      if ( j == FD_SHARP )
      {
         // The large layers do not need every pixel.
         from = from.map( d => fdReduce( d, w, h ).data );
         mask = fdReduce( mask, w, h ).data.map( v => (v > 0.5) ? 1 : 0 );
         light = fdReduce( light, w, h );
         lw = light.width;
         lh = light.height;
         light = light.data;
         block = FD_BLOCK/FD_REDUCE;
      }
      let step = (1 << j)*block/FD_BLOCK, pixels = lw*lh, next = from.map( d => fdSmooth( d, lw, lh, step ) ), square = new Float32Array( pixels );
      let nextLight = fdSmooth( light, lw, lh, step ), typical = 0;
      from.forEach( ( d, n ) =>
      {
         let layer = new Float32Array( pixels );
         for ( let i = 0; i < pixels; ++i )
         {
            layer[i] = d[i] - next[n][i];
            square[i] += layer[i]*layer[i]/from.length;
         }
         if ( j == 0 )
            typical += fdMedianOf( fdBlockNoise( layer, mask, w, h ).data.filter( v => v > 0 ) )/from.length;
      } );
      if ( j == 0 )
      {
         // The grain of the image itself tells its scale and how many frames it has.
         let own = new Float32Array( pixels );
         for ( let i = 0; i < pixels; ++i )
            own[i] = light[i] - nextLight[i];
         match = fdMedianOf( fdBlockNoise( own, mask, w, h ).data.filter( v => v > 0 ) )/typical;
         if ( !(typical > 0) || !(match > 0.05 && match < 20) )
            throw new Error( "The part stacks do not fit this image. They must be different stacks, each from other " +
                             "frames of this image." );
      }

      // The strength of the difference in blocks, averaged over an area that holds enough
      // structures of this size.
      const AREA = 6/Math.sqrt( signs.length );
      let bw = Math.ceil( w/FD_BLOCK ), bh = Math.ceil( h/FD_BLOCK );
      let sum = new Float32Array( bw*bh ), count = new Float32Array( bw*bh ), all = 0, n = 0;
      for ( let y = 0, i = 0; y < lh; ++y )
         for ( let x = 0, row = Math.floor( y/block )*bw; x < lw; ++x, ++i )
            if ( !mask[i] )
            {
               let k = row + Math.floor( x/block ), v = square[i];
               sum[k] += v;
               ++count[k];
               all += v;
               ++n;
            }
      for ( let s = 1; s <= Math.max( 1, AREA*step/block ); s *= 2 )
      {
         sum = fdSmooth( sum, bw, bh, s );
         count = fdSmooth( count, bw, bh, s );
      }
      let rms = Math.max( 1e-12, Math.sqrt( all/Math.max( 1, n ) ) );
      sigmas.push( match*rms );
      maps.push( { width: bw, height: bh, data: sum.map( ( v, k ) => (count[k] > 1/FD_REDUCE) ? Math.max( 0.05, Math.sqrt( v/count[k] )/rms ) : 1 ) } );

      // The wisps and bumps, not the grain.
      if ( j >= 2 && j <= 5 )
      {
         let power = new Float32Array( pixels ), noise = new Float32Array( pixels );
         for ( let i = 0; i < pixels; ++i )
         {
            let v = light[i] - nextLight[i], d = match*match*square[i];
            power[i] = v*v;
            noise[i] = v*v - d;
         }
         let area = step;
         if ( j < FD_SHARP )
         {
            power = fdReduce( power, w, h ).data;
            noise = fdReduce( noise, w, h ).data;
            area = Math.max( 1, step/FD_REDUCE );
         }
         let rw = Math.ceil( w/FD_REDUCE ), rh = Math.ceil( h/FD_REDUCE );
         [power, noise] = [power, noise].map( a => fdSmooth( fdSmooth( a, rw, rh, area ), rw, rh, 2*area ) );
         if ( !total )
         {
            shared = new Float32Array( rw*rh );
            total = new Float32Array( rw*rh );
         }
         let unit = 1/(sigmas[j]*sigmas[j]);
         for ( let i = 0; i < total.length; ++i )
         {
            total[i] += unit*power[i];
            shared[i] += unit*noise[i];
         }
      }
      from = next;
      light = nextLight;
   }
   for ( let i = 0; i < shared.length; ++i )
      shared[i] = (total[i] > 0) ? Math.max( 0, Math.min( 1, shared[i]/total[i] ) ) : 0;
   // What the grain alone would give in the large layers. The rest are bumps.
   let grain = sigmas.map( ( s, j ) => (j < FD_SHARP) ? s :
                           Math.min( s, sigmas[FD_SHARP - 1]*FD_LAYER_NOISE[j]/FD_LAYER_NOISE[FD_SHARP - 1] ) );
   let excess = Math.max( 1, ...sigmas.map( ( s, j ) => (j == 3 || j == 4) ? s/grain[j] : 1 ) );
   channel.known = { grain: grain, measured: sigmas, maps: maps, excess: excess, match: match };
   channel.trust = { data: shared, width: Math.ceil( w/FD_REDUCE ), height: Math.ceil( h/FD_REDUCE ) };
}

// The median of each block.
function fdBlockLevels( data, w, h, block )
{
   let out = [], v = new Float64Array( block*block );
   for ( let y0 = 0; y0 < h; y0 += block )
      for ( let x0 = 0; x0 < w; x0 += block )
      {
         let n = 0;
         for ( let y = y0; y < Math.min( h, y0 + block ); ++y )
            for ( let x = x0 + (y & 1); x < Math.min( w, x0 + block ); x += 2 )
               v[n++] = data[y*w + x];
         out.push( fdMedianIn( v, n ) );
      }
   return out;
}

// ----------------------------------------------------------------------------
// Gradients
// ----------------------------------------------------------------------------

const FD_GRADIENTS = [
   { name: "No: the image has none, or it is removed already" },
   { name: "Gentle: a tilt, from the darkest sky", terms: 3 },
   { name: "Normal: a tilt and a curve, from the darkest sky", terms: 6 },
   { name: "MGC with the sky survey: OIII image", filter: "OIII", wavelength: 500.7 },
   { name: "MGC with the sky survey: Ha image", filter: "Ha", wavelength: 656.3 },
   { name: "MGC with the sky survey: color image, red, green and blue", color: true }
];

const FD_SAMPLE = 16;       // side of the areas that measure the sky, in cells of the reduced image

// The parts of the model at a position from -1 to 1: level, tilt and curve.
function fdTerms( x, y )
{
   return [1, x, y, x*x, x*y, y*y];
}

// Solves a small system of linear equations. Returns null if there is no solution.
function fdSolve( matrix, right )
{
   let n = right.length, m = matrix.map( ( row, i ) => row.concat( right[i] ) );
   for ( let c = 0; c < n; ++c )
   {
      let best = c;
      for ( let i = c + 1; i < n; ++i )
         if ( Math.abs( m[i][c] ) > Math.abs( m[best][c] ) )
            best = i;
      [m[c], m[best]] = [m[best], m[c]];
      if ( Math.abs( m[c][c] ) < 1e-9 )
         return null;
      for ( let i = 0; i < n; ++i )
         if ( i != c )
         {
            let f = m[i][c]/m[c][c];
            for ( let k = c; k <= n; ++k )
               m[i][k] -= f*m[c][k];
         }
   }
   return m.map( ( row, i ) => row[n]/row[i] );
}

/*
 * Models the gradient as a smooth surface through the darkest sky. Nebula only adds light,
 * so areas above the surface are dropped until the ones that are left agree with it. The
 * model is too stiff to follow a nebula, but light that fills the whole image evenly
 * cannot be told from a gradient.
 *
 * Returns { at, share, sides }: the gradient at a pixel, the share of the image that was used
 * as sky, and in how many quarters of the image there was enough of it.
 */
function fdFitGradient( data, w, h, terms )
{
   let low = fdReduce( data, w, h ), levels = fdBlockLevels( low.data, low.width, low.height, FD_SAMPLE );
   let bw = Math.ceil( low.width/FD_SAMPLE ), bh = Math.ceil( low.height/FD_SAMPLE ), size = FD_SAMPLE*FD_REDUCE;
   let place = ( v, n ) => 2*(v + 0.5)/n - 1, points = [];
   // The rim of a stack is often black or noisy.
   for ( let j = 1; j < bh - 1; ++j )
      for ( let i = 1; i < bw - 1; ++i )
         if ( levels[j*bw + i] > 0 )
         {
            let x = place( Math.min( w, (i + 0.5)*size ), w ), y = place( Math.min( h, (j + 0.5)*size ), h );
            points.push( { x: x, y: y, v: levels[j*bw + i], t: fdTerms( x, y ).slice( 0, terms ) } );
         }
   let used = points, model = null;
   let value = ( m, t ) => t.reduce( ( sum, f, k ) => sum + f*m[k], 0 );
   for ( let pass = 0; pass < 60 && used.length >= 4*terms; ++pass )
   {
      let matrix = Array.from( { length: terms }, () => new Array( terms ).fill( 0 ) ), right = new Array( terms ).fill( 0 );
      for ( let p of used )
         for ( let a = 0; a < terms; ++a )
         {
            right[a] += p.t[a]*p.v;
            for ( let b = 0; b < terms; ++b )
               matrix[a][b] += p.t[a]*p.t[b];
         }
      let solved = fdSolve( matrix, right );
      if ( !solved )
         break;
      model = solved;
      // The areas below the surface hold no nebula, so they tell how much the sky varies.
      let below = used.map( p => p.v - value( model, p.t ) ).filter( d => d < 0 ).map( d => -d );
      let spread = 1.4826*fdMedianOf( below );
      let next = points.filter( p => p.v - value( model, p.t ) < 1.5*spread );
      if ( next.length == used.length && next.every( ( p, i ) => p === used[i] ) )
         break;
      used = next;
   }
   if ( !model )
      throw new Error( "There is too little sky in this image to find a gradient. Choose \"No\" for the gradient." );
   let quarters = [0, 0, 0, 0];
   used.forEach( p => ++quarters[((p.y > 0) ? 2 : 0) + ((p.x > 0) ? 1 : 0)] );
   return { at: ( x, y ) => value( model, fdTerms( place( x, w ), place( y, h ) ).slice( 0, terms ) ),
            share: used.length/points.length, sides: quarters.filter( n => n >= 0.05*points.length/4 ).length };
}

// Subtracts a gradient, given as a reduced image, and keeps the level of the sky. Black
// borders stay black.
function fdSubtract( data, gradient, w, h )
{
   for ( let y = 0; y < h; y += FD_TILE )
      for ( let x = 0; x < w; x += FD_TILE )
      {
         let tw = Math.min( FD_TILE, w - x ), th = Math.min( FD_TILE, h - y ), part = fdEnlarge( gradient, x, y, tw, th );
         for ( let j = 0, k = 0; j < th; ++j )
            for ( let i = (y + j)*w + x, end = i + tw; i < end; ++i, ++k )
               if ( data[i] > 0 )
                  data[i] -= part[k];
      }
}

// Finds the gradient of an analyzed channel and removes it.
function fdRemoveGradient( channel, w, h, terms )
{
   let fit = fdFitGradient( channel.starless, w, h, terms ), rw = Math.ceil( w/FD_REDUCE ), rh = Math.ceil( h/FD_REDUCE );
   let model = new Float32Array( rw*rh );
   for ( let j = 0, i = 0; j < rh; ++j )
      for ( let k = 0; k < rw; ++k, ++i )
         model[i] = fit.at( (k + 0.5)*FD_REDUCE - 0.5, (j + 0.5)*FD_REDUCE - 0.5 );
   // The darkest corner keeps its level, so nothing falls below zero.
   let least = model.reduce( ( a, v ) => Math.min( a, v ), Infinity );
   channel.gradient = { data: model.map( v => v - least ), width: rw, height: rh };
   channel.gradientFit = fit;
   fdSubtract( channel.original, channel.gradient, w, h );
   fdSubtract( channel.starless, channel.gradient, w, h );
}

// What a correction took out of an image, as a reduced image.
function fdDifference( before, after, w, h )
{
   return fdReduce( before.map( ( v, i ) => v - after[i] ), w, h );
}

/*
 * Removes the gradient of a view with MultiscaleGradientCorrection, which compares the image
 * with the MARS sky survey. It needs the flux calibration of the stars first. Both run on
 * a copy, and the copy is closed again. Returns the corrected channels.
 */
function fdCorrectWithSurvey( view, choice )
{
   let color = fdIsColor( view ), list = color ? [0, 1, 2] : [0], window = view.window, copy = null, { width, height } = view.image;
   if ( typeof MultiscaleGradientCorrection == "undefined" || typeof SpectrophotometricFluxCalibration == "undefined" )
      throw new Error( "This version of PixInsight has no MGC. Choose \"Normal\" for the gradient." );
   if ( color != !!choice.color )
      throw new Error( color ? "This image is in color. Choose MGC for a color image." : "This image is not in color. Choose MGC for its filter." );
   if ( !window.hasAstrometricSolution )
      throw new Error( "MGC must know where in the sky the image is. Solve " + view.id + " first with Script > Astrometry > " +
                       "ImageSolver, then analyze again. Or choose \"Normal\" for the gradient, which does not need this." );
   try
   {
      copy = fdNewWindow( width, height, color, "fd_tmp_gradient" );
      fdWrite( copy.mainView, list.map( c => fdReadChannels( view.image, [c] ) ) );
      fdCopyMetadata( copy, window );
      let flux = new SpectrophotometricFluxCalibration;
      flux.narrowbandMode = !color;
      if ( !color )
      {
         flux.grayFilterWavelength = choice.wavelength;
         flux.grayFilterBandwidth = 3;
      }
      flux.generateGraphs = false;
      if ( !flux.executeOn( copy.mainView, false ) )
         throw new Error( "SpectrophotometricFluxCalibration failed, and MGC needs it. The Process Console tells why. It needs an " +
                          "image with stars and the Gaia DR3/SP files. Or choose \"Normal\" for the gradient." );
      let gradient = new MultiscaleGradientCorrection;
      gradient.command = "set-default-database-files";
      gradient.executeGlobal();
      gradient.command = "";
      gradient.useMARSDatabase = true;
      if ( !color )
         gradient.grayMARSFilter = choice.filter;
      gradient.showGradientModel = false;
      if ( !gradient.executeOn( copy.mainView, false ) )
         throw new Error( "MGC failed. The Process Console tells why. It needs the MARS files, and they must cover this part " +
                          "of the sky in this filter. Or choose \"Normal\" for the gradient." );
      return list.map( c => fdReadChannels( copy.mainView.image, [c] ) );
   }
   finally
   {
      if ( copy )
         copy.forceClose();
   }
}

/*
 * Everything the adjustments need, for each channel:
 * { original, stars, starless, mask, noise, low, lowClean, lowSmooth, lowGlow, lowLanes, clean, smooth, done,
 *   sky, top, pixelNoise, largeNoise }.
 */
function fdAnalyze( original, w, h )
{
   let starless = original.slice(), lifted = fdLiftStars( starless, w, h );
   return { original: original, stars: lifted.light, starCount: lifted.count, mask: lifted.mask, starless: starless };
}

// ----------------------------------------------------------------------------
// The result
// ----------------------------------------------------------------------------

// The curvature that brightens the dimmest light by a factor: k/asinh( k ) = boost.
function fdCurve( boost )
{
   if ( boost <= 1.001 )
      return 0;
   let low = 0, high = 1000;
   for ( let i = 0; i < 60; ++i )
   {
      let k = (low + high)/2;
      if ( k/Math.asinh( k ) < boost )
         low = k;
      else
         high = k;
   }
   return low;
}

/*
 * Part of the result: one array of width*height pixels per channel. what is 0 for the
 * result, 1 for the image before, 2 for what was taken out as noise, 3 for how much of
 * the light repeats in all part stacks.
 * quick uses the reduced image where the sharp layers are not calculated.
 * At scale < 1, each pixel is the mean of up to 3 x 3 pixels of the image.
 */
function fdCombine( channels, settings, w, region, width, height, what, quick )
{
   let count = channels.length, k = fdCurve( settings.boost ), full = (k > 0) ? Math.asinh( k ) : 1;
   let mean = key => channels.reduce( ( sum, c ) => sum + c[key], 0 )/count;
   let top = settings.protect*mean( "top" ), unit = mean( "largeNoise" ), start = settings.start*unit;
   let stepX = (region.x1 - region.x0)/width, stepY = (region.y1 - region.y0)/height;
   let n = Math.min( 3, Math.max( 1, Math.round( stepX ) ) );
   let out = channels.map( () => new Float32Array( width*height ) ), light = new Float64Array( count );
   let clean = new Float64Array( count ), large = new Float64Array( count ), glow = new Float64Array( count );
   for ( let y = 0, o = 0; y < height; ++y )
      for ( let x = 0; x < width; ++x, ++o )
         for ( let j = 0; j < n; ++j )
            for ( let i = 0; i < n; ++i )
            {
               let px = region.x0 + Math.floor( (x + (i + 0.5)/n)*stepX ), py = region.y0 + Math.floor( (y + (j + 0.5)/n)*stepY );
               let at = py*w + px;
               if ( what == 1 || what == 3 || what == 4 )
               {
                  let gradient = ( c, v ) => (channels[c].gradient && v != 0) ? fdReducedAt( channels[c].gradient, px, py ) : 0;
                  for ( let c = 0; c < count; ++c )
                     out[c][o] += ((what == 1) ? channels[c].original[at] + gradient( c, channels[c].original[at] ) :
                                   (what == 4) ? gradient( c, 1 ) : fdReducedAt( channels[c].trust, px, py ))/(n*n);
                  continue;
               }
               for ( let c = 0; c < count; ++c )
               {
                  clean[c] = quick ? fdReducedAt( channels[c].lowClean, px, py ) : channels[c].clean[at];
                  large[c] = quick ? fdReducedAt( channels[c].lowSmooth, px, py ) : channels[c].smooth[at];
               }
               if ( what == 2 )
               {
                  for ( let c = 0; c < count; ++c )
                     out[c][o] += settings.amount*(channels[c].original[at] - channels[c].stars[at] - clean[c])/(n*n);
                  continue;
               }
               // One factor for all channels, so that the color stays.
               let smooth = 0, wide = 0, lane = 0;
               for ( let c = 0; c < count; ++c )
               {
                  glow[c] = fdReducedAt( channels[c].lowGlow, px, py );
                  smooth += (large[c] - channels[c].sky)/count;
                  wide += (glow[c] - channels[c].sky)/count;
                  lane += fdReducedAt( channels[c].lowLanes, px, py )/count;
               }
               let extra = settings.detail*Math.max( 0, 1 - Math.max( 0, smooth )/top );
               let pixel = 0;
               for ( let c = 0; c < count; ++c )
               {
                  light[c] = clean[c] - channels[c].sky + extra*(clean[c] - large[c]);
                  pixel += light[c]/count;
               }
               // The wide glow sets the factor, so that the structures in it keep their contrast.
               // Only what is far brighter than the glow around it is held back.
               let factor = 1, own = Math.max( 0, smooth, pixel )/top, level = Math.max( wide/top, own*(0.5 + 0.5*own) );
               if ( k > 0 && level > 0 && level < 1 && level*top > start )
               {
                  let t = Math.min( 1, (level*top - start)/Math.max( start, 0.05*top ) );
                  factor += (Math.asinh( k*level )/(full*level) - 1)*t*t*(3 - 2*t);
               }
               // The same gain for all but the strongest structures.
               let more = (settings.contrast - 1)/(1 + Math.abs( smooth - wide )/(0.5*top));
               // The glow of a bright nebula reaches over the sky beside it. Only a lane with light
               // on both sides gets darker, and only by light that is there, else a black rim would form.
               let darker = more*(wide - smooth);
               if ( darker > 0 )
               {
                  let most = Math.min( 0.8*Math.max( 0, smooth ) + unit, 1.5*(settings.contrast - 1)*lane );
                  more *= most/(most + darker);
               }
               for ( let c = 0; c < count; ++c )
               {
                  let q = channels[c];
                  let noise = q.original[at] - q.stars[at] - clean[c];
                  // Sky a little below the sky level is not brightened: that would dig a black bar
                  // into the sky beside a bright nebula, whose wide glow sets the factor there.
                  let own = light[c] + more*(clean[c] - glow[c]);
                  let v = q.sky + ((own > 0) ? factor : 1)*own + q.stars[at] + (1 - settings.amount)*noise;
                  out[c][o] += Math.max( 0, Math.min( 1, v ) )/(n*n);
               }
            }
   return out;
}

// Black point and midtones that bring the background of a channel to a fifth of white.
function fdStretchOf( data )
{
   let sample = [], stride = Math.max( 1, Math.floor( data.length/200000 ) );
   for ( let i = 0; i < data.length; i += stride )
      sample.push( data[i] );
   let median = fdMedianOf( sample ), sigma = fdRobustSigma( sample, median );
   let black = Math.max( 0, median - 2.8*sigma );
   let v = Math.max( 0.000001, median - black )/(1 - black);
   return { black: black, midtones: v*(0.2 - 1)/(2*v*0.2 - 0.2 - v) };
}

function fdStretched( value, { black, midtones: m } )
{
   let x = (value - black)/(1 - black);
   return (x <= 0) ? 0 : (x >= 1) ? 1 : (m - 1)*x/((2*m - 1)*x - m);
}

// Writes three arrays of pixels to the channels of a hidden or new color image.
function fdWrite( view, channels, change )
{
   view.beginProcess( UndoFlag.NoSwapFile );
   try
   {
      for ( let c = 0; c < channels.length; ++c )
      {
         let pixels = channels[c], it = new ImageIterator( view.image, c );
         for ( let y = 0, i = 0; y < view.image.height; ++y )
         {
            let row = it[y], width = view.image.width;
            for ( let x = 0; x < width; ++x, ++i )
               row[x] = change ? change( pixels[i], c ) : pixels[i];
         }
         it.free();
      }
   }
   finally
   {
      view.endProcess();
   }
}

// ----------------------------------------------------------------------------
// User interface
// ----------------------------------------------------------------------------

function fdVisibleRegion( imageWidth, imageHeight, paneWidth, paneHeight, zoom, cx, cy )
{
   let span = ( size, pane, center ) =>
   {
      let n = Math.max( 1, Math.min( size, Math.round( pane/zoom ) ) );
      let start = Math.max( 0, Math.min( size - n, Math.round( center - n/2 ) ) );
      return [start, start + n];
   };
   let [x0, x1] = span( imageWidth, paneWidth, cx );
   let [y0, y1] = span( imageHeight, paneHeight, cy );
   return { x0: x0, y0: y0, x1: x1, y1: y1 };
}

class PreviewPane extends Frame
{
   constructor( parent, onChange )
   {
      super( parent );
      this.onChange = onChange;
      this.message = "";
      this.bitmap = null;
      this.imageWidth = this.imageHeight = 0;
      this.zoom = 1;
      this.cx = this.cy = 0;
      this.drag = null;
      this.setScaledMinSize( 520, 480 );
      this.toolTip = "<p>Drag to move. Turn the wheel to zoom. Double-click to switch between the whole image and " +
                     "100%. Look at details at 100%.</p>";

      this.onPaint = () =>
      {
         let g = new Graphics( this );
         try
         {
            g.fillRect( 0, 0, this.width, this.height, new Brush( 0xff181818 ) );
            if ( this.bitmap )
            {
               let w = this.shown.width*this.zoom, h = this.shown.height*this.zoom;
               let x = Math.max( 0, (this.width - w)/2 ) + (this.drag ? this.drag.dx : 0);
               let y = Math.max( 0, (this.height - h)/2 ) + (this.drag ? this.drag.dy : 0);
               g.drawScaledBitmap( x, y, x + w, y + h, this.bitmap );
            }
            else
            {
               g.pen = new Pen( 0xffb0b0b0 );
               g.drawTextRect( 8, 8, this.width - 8, this.height - 8, this.message,
                               TextAlignment.Center | TextAlignment.VertCenter );
            }
         }
         finally
         {
            g.end();
         }
      };
      this.onResize = () =>
      {
         this.onChange();
      };
      this.onMousePress = ( x, y ) =>
      {
         if ( this.bitmap )
            this.drag = { x: x, y: y, dx: 0, dy: 0 };
      };
      this.onMouseMove = ( x, y ) =>
      {
         if ( !this.drag )
            return;
         this.drag.dx = x - this.drag.x;
         this.drag.dy = y - this.drag.y;
         this.repaint();
      };
      this.onMouseRelease = () =>
      {
         if ( !this.drag )
            return;
         let d = this.drag;
         this.drag = null;
         if ( d.dx == 0 && d.dy == 0 )
            return;
         let r = this.region();
         this.cx = (r.x0 + r.x1)/2 - d.dx/this.zoom;
         this.cy = (r.y0 + r.y1)/2 - d.dy/this.zoom;
         this.onChange();
      };
      this.onMouseWheel = ( x, y, delta ) =>
      {
         if ( this.bitmap )
            this.setZoom( this.zoom*((delta < 0) ? 1.5 : 1/1.5) );
      };
      this.onMouseDoubleClick = () =>
      {
         if ( this.bitmap )
            this.setZoom( (this.zoom == 1) ? 0 : 1 );
      };
   }

   setZoom( zoom )
   {
      let fit = Math.min( 1, this.width/this.imageWidth, this.height/this.imageHeight );
      zoom = Math.max( fit, Math.min( 4, zoom ) );
      // Steps of 1.5 come back to 1 with a rounding error.
      this.zoom = (Math.abs( zoom - 1 ) < 0.01) ? 1 : zoom;
      this.onChange();
   }

   // Starts at 100% in the middle of the image.
   reset( width, height )
   {
      this.imageWidth = width;
      this.imageHeight = height;
      this.zoom = 1;
      this.cx = width/2;
      this.cy = height/2;
   }

   region()
   {
      return fdVisibleRegion( this.imageWidth, this.imageHeight, this.width, this.height, this.zoom, this.cx, this.cy );
   }

   showBitmap( bitmap, region )
   {
      this.bitmap = bitmap;
      this.shown = { width: region.x1 - region.x0, height: region.y1 - region.y0 };
      this.repaint();
   }

   showMessage( text )
   {
      this.bitmap = null;
      this.message = text;
      this.repaint();
   }
}

function fdSlider( parent, labelWidth, text, low, high, precision, toolTip )
{
   let n = new NumericControl( parent );
   n.label.text = text;
   n.label.setFixedWidth( labelWidth );
   n.setRange( low, high );
   n.slider.setRange( 0, Math.round( (high - low)*Math.pow( 10, precision ) ) );
   n.slider.setScaledMinWidth( 160 );
   n.setPrecision( precision );
   n.toolTip = "<p>" + toolTip + "</p>";
   return n;
}

// Zoomed out further than this, the sharp layers cannot be seen, and a large area would take
// long. The preview then uses the reduced image.
const FD_QUICK_ZOOM = 0.5;

const FD_VIEWS = ["Result", "Before", "What was taken out as noise", "What repeats in all part stacks", "Gradient that was removed"];

// The images that can be a part stack of a view: those of the same size and color.
function fdPartSources( view )
{
   let same = [], otherSize = [];
   for ( let window of ImageWindow.windows )
   {
      let v = window.mainView;
      if ( v.id == view.id || v.id.startsWith( "fd_tmp_" ) || fdIsColor( v ) != fdIsColor( view ) )
         continue;
      if ( v.image.width == view.image.width && v.image.height == view.image.height )
         same.push( v );
      else
         otherSize.push( v );
   }
   return { same: same, otherSize: otherSize };
}

/*
 * What a name tells about an image as a part stack of a view: { count, index }, or null.
 * _half1 and _half2 are two parts, _part1 to _part4 are four. The name must begin like
 * that of the view, so that OIII does not get the parts of SII.
 */
function fdGuessPart( id, viewId )
{
   let m = id.toLowerCase().match( /^(.*?)_?(odd|even|half_?([12ab])|part_?([1-4]))(?:_\d+)?$/ ), name = viewId.toLowerCase();
   if ( !m || m[1] == "" || !(name.startsWith( m[1] ) || m[1].startsWith( name )) )
      return null;
   if ( m[4] )
      return { count: 4, index: Number( m[4] ) - 1 };
   return { count: 2, index: (m[2] == "odd" || m[3] == "1" || m[3] == "a") ? 0 : 1 };
}

// The part stacks of a view that the names tell without doubt: four, two or none.
function fdGuessParts( views, viewId )
{
   for ( let count of [4, 2] )
   {
      let found = Array.from( { length: count }, ( _, i ) => views.filter( v =>
      {
         let guess = fdGuessPart( v.id, viewId );
         return guess && guess.count == count && guess.index == i;
      } ) );
      if ( found.every( list => list.length == 1 ) )
         return found.map( list => list[0] );
   }
   return [];
}

// ----------------------------------------------------------------------------
// Making the part stacks
// ----------------------------------------------------------------------------

// Sets a parameter of a process to one of its named values, however this version of
// PixInsight stores them. An unknown name leaves the default.
function fdSetOption( process, parameter, type, name )
{
   let value = (type[name] !== undefined) ? type[name] : type.prototype[name];
   if ( value !== undefined )
      process[parameter] = value;
   else
      Console.warningln( "** " + FD_TITLE + ": this version of PixInsight has no option " + name + " for " + parameter + "." );
}

function fdFileName( path )
{
   return path.substring( path.lastIndexOf( "/" ) + 1 );
}

// Deals the frames like cards, in the order of their names, which hold the date and number.
// So all parts see the same nights, moonlight and seeing.
function fdSplitFrames( paths, count )
{
   let sorted = paths.slice().sort( ( a, b ) => fdFileName( a ).localeCompare( fdFileName( b ), "en", { numeric: true } ) );
   return Array.from( { length: count }, ( _, k ) => sorted.filter( ( _, i ) => i % count == k ) );
}

// Whether StarAlignment has made all the frames. It adds _r to the names.
function fdLooksAligned( paths )
{
   return paths.every( path => /_r(_\w+)?\.\w+$/i.test( path ) );
}

// Width, height and color of an image file.
function fdMeasureFile( path )
{
   let windows = ImageWindow.open( path );
   if ( !windows || windows.length == 0 )
      throw new Error( "This frame could not be opened: " + path );
   let view = windows[0].mainView;
   let info = { width: view.image.width, height: view.image.height, color: fdIsColor( view ) };
   for ( let window of windows )
      window.forceClose();
   return info;
}

// Aligns frames to a view. Writes the aligned frames to a folder and returns their paths.
function fdAlignFrames( paths, view, folder )
{
   let P = new StarAlignment;
   P.referenceImage = view.id;
   P.referenceIsFile = false;
   P.targets = paths.map( path => [true, true, path] );
   P.outputDirectory = folder;
   P.outputExtension = ".xisf";
   P.outputPostfix = "_r";
   P.overwriteExistingFiles = true;
   P.generateDrizzleData = false;
   P.noGUIMessages = true;
   fdSetOption( P, "onError", StarAlignment, "Continue" );
   let ok = P.executeGlobal();
   let done = (P.outputData || []).map( row => row[0] ).filter( path => path && File.exists( path ) );
   if ( !ok && done.length == 0 )
      throw new Error( "The frames could not be aligned to " + view.id + ". If it has no stars, choose the stack with stars in " +
                       "section 1, make the part stacks, and then go back to the image without stars." );
   return done;
}

// Stacks frames that are aligned. Returns the window of the stack.
function fdStackFrames( paths, id )
{
   let P = new ImageIntegration;
   P.images = paths.map( path => [true, path, "", ""] );
   fdSetOption( P, "combination", ImageIntegration, "Average" );
   fdSetOption( P, "normalization", ImageIntegration, "AdditiveWithScaling" );
   fdSetOption( P, "rejectionNormalization", ImageIntegration, "Scale" );
   fdSetOption( P, "weightMode", ImageIntegration, "PSFSignalWeight" );
   // Not PercentileClip, also for few frames: with the dark sky of narrowband it rejects
   // plain noise, and the noise would be measured too low.
   fdSetOption( P, "rejection", ImageIntegration, "WinsorizedSigmaClip" );
   P.generateIntegratedImage = true;
   P.generateRejectionMaps = false;
   P.generateDrizzleData = false;
   P.showImages = true;
   P.noGUIMessages = true;
   let window = P.executeGlobal() ? ImageWindow.windowById( P.integrationImageId ) : null;
   if ( !window || window.isNull )
      throw new Error( "ImageIntegration could not stack the frames. The Process Console tells why." );
   window.mainView.id = fdUniqueId( id );
   return window;
}

// Four stacks measure the noise better than two, but only if each has enough frames to
// remove satellites and hot pixels.
function fdBestCount( frames )
{
   return (frames >= 32) ? 4 : 2;
}

/*
 * Makes two or four stacks from the frames of a view, with its size and position. Frames that are
 * aligned already and have the size of the view are used as they are. The others are
 * aligned first, into a temporary folder that is deleted afterwards. The frames
 * themselves are only read. Returns the windows, and how many frames were left out.
 */
function fdMakeParts( view, paths, wanted )
{
   const LEAST = 3*(wanted || 2);
   let tooFew = "Each part stack needs at least 3 frames, so " + (wanted || 2) + " part stacks need " + LEAST + " or more. From 8 frames " +
                "each, satellites and hot pixels are removed well.";
   if ( paths.length < LEAST )
      throw new Error( tooFew );
   let first = fdMeasureFile( paths[0] ), { width, height } = view.image;
   if ( first.color != fdIsColor( view ) )
      throw new Error( first.color ? "The frames are in color, but " + view.id + " is not." :
                       view.id + " is in color, but the frames are not. Choose frames that are debayered." );
   let folder = null, used = paths, windows = [];
   try
   {
      if ( !fdLooksAligned( paths ) || first.width != width || first.height != height )
      {
         folder = File.systemTempDirectory + "/FaintDetail_" + Date.now();
         File.createDirectory( folder );
         used = fdAlignFrames( paths, view, folder );
         if ( used.length < LEAST )
            throw new Error( "Only " + used.length + " of " + paths.length + " frames could be aligned to " + view.id + ". " + tooFew );
      }
      let count = wanted || fdBestCount( used.length ), name = (count == 4) ? "_part" : "_half";
      fdSplitFrames( used, count ).forEach( ( part, k ) => windows.push( fdStackFrames( part, view.id + name + (k + 1) ) ) );
      for ( let window of windows )
         if ( window.mainView.image.width != width || window.mainView.image.height != height )
            throw new Error( "The part stacks do not have the size of " + view.id + "." );
   }
   catch ( x )
   {
      windows.forEach( window => window.forceClose() );
      throw x;
   }
   finally
   {
      if ( folder )
         fdRemoveAligned( folder, used, paths );
   }
   return { windows: windows, left: paths.length - used.length, aligned: folder !== null };
}

// Deletes the aligned frames that this script made, and their folder.
function fdRemoveAligned( folder, made, originals )
{
   try
   {
      for ( let path of made )
         if ( path.startsWith( folder + "/" ) && !originals.includes( path ) )
            File.remove( path );
      File.removeDirectory( folder );
   }
   catch ( x )
   {
      Console.warningln( "** Temporary files are left in " + folder + ": " + x.message );
   }
}

const FD_COUNTS = [
   { name: "Automatic: four from 32 frames on, else two", count: 0 },
   { name: "Two part stacks", count: 2 },
   { name: "Four part stacks", count: 4 }
];

class FaintDetailDialog extends Dialog
{
   constructor()
   {
      super();
      this.windowTitle = FD_TITLE + " " + FD_VERSION;
      this.userResizable = true;
      this.settings = fdLoadSettings();
      this.view = null;
      this.channels = null;     // the analyzed image
      this.output = null;
      this.busy = false;
      this.labelWidth = this.font.width( "Keep the sky dark below:M" );

      let row = ( ...items ) =>
      {
         let s = new HorizontalSizer;
         s.spacing = 6;
         items.forEach( item => (item === null) ? s.addStretch() : s.add( item, (item instanceof PushButton || item instanceof Label) ? 0 : 100 ) );
         return s;
      };
      let label = text =>
      {
         let l = new Label( this );
         l.text = text;
         l.textAlignment = TextAlignment.Right | TextAlignment.VertCenter;
         l.setFixedWidth( this.labelWidth );
         return l;
      };
      let combo = ( toolTip, onSelect ) =>
      {
         let c = new ComboBox( this );
         c.toolTip = "<p>" + toolTip + "</p>";
         c.onItemSelected = () => this.guard( onSelect );
         return c;
      };
      let button = ( text, toolTip, onClick ) =>
      {
         let b = new PushButton( this );
         b.text = text;
         b.toolTip = "<p>" + toolTip + "</p>";
         b.onClick = () => this.guard( onClick );
         return b;
      };
      let group = ( title, ...rows ) =>
      {
         let g = new GroupBox( this );
         g.title = title;
         g.sizer = new VerticalSizer;
         g.sizer.margin = 8;
         g.sizer.spacing = 6;
         rows.forEach( r => g.sizer.add( r ) );
         return g;
      };

      this.timer = new Timer( 0.2, false/*periodic*/ );
      this.timer.onTimeout = () => this.guard( () => this.updatePreview() );

      this.hint = new Label( this );
      this.hint.wordWrapping = true;
      this.hint.setScaledMinHeight( 36 );

      // 1. Image
      this.views = ImageWindow.windows.map( window => window.mainView ).filter( view => !view.id.startsWith( "fd_tmp_" ) );
      this.viewCombo = combo( "The linear image to work on, such as your OIII or SII stack. An image without stars (from StarXTerminator) gives the best result, " +
                              "because the wide halos of bright stars also look like nebula.",
                              () => this.selectView( this.views[this.viewCombo.currentItem] ) );
      this.views.forEach( view => this.viewCombo.addItem( view.id ) );
      this.analyzeButton = button( "Analyze the image", "Finds the stars, measures the noise at every size of structure, and " +
                                   "separates it from the nebula. Your image is not changed.", () => this.analyze() );
      this.partCombos = [1, 2, 3, 4].map( n => combo( "Optional. Part stack " + n + ": a stack of the same filter from a part of the " +
         "frames, such as every second or every fourth frame. Use two or four of them. Real light is the same in all part stacks " +
         "and noise is not, so bumps can be told from nebula. They must be aligned to the image above and have its size.",
         () => this.partsChanged() ) );
      this.gradientCombo = combo( "A gradient would be brightened like nebula, so it is removed first. Gentle and Normal lay a stiff " +
         "surface through the darkest sky. They need some empty sky, best on all sides. If nebula fills the image, use Gentle or MGC. MGC " +
         "compares the image with a real survey of the sky, so it can tell wide nebula from a gradient. It needs a " +
         "plate-solved image with stars, the Gaia DR3/SP files and the MARS files. Look at \"Gradient that was removed\" in section 3: it must " +
         "not show the shape of the nebula.", () =>
      {
         this.settings.gradient = this.gradientCombo.currentItem;
         this.partsChanged();
      } );
      FD_GRADIENTS.forEach( g => this.gradientCombo.addItem( g.name ) );
      this.gradientCombo.currentItem = this.settings.gradient;
      this.countCombo = combo( "How many part stacks to make. Four measure the noise a little better, but each needs " +
                               "about 8 frames to remove satellites and hot pixels well.", () => {} );
      FD_COUNTS.forEach( c => this.countCombo.addItem( c.name ) );
      this.countCombo.currentItem = 0;
      this.framesButton = button( "Make part stacks from frames...", "Choose all frames of this filter. The script aligns them to " +
         "the image above, deals them out to two or four parts, and stacks each part. The frames must be calibrated, and in " +
         "color if the image is. Those in the \"registered\" folder of WBPP are the best choice: if they have the size of the image, " +
         "they need no new alignment. The frames are not changed.", () => this.makeParts() );

      // 2. Adjustments
      this.sliders = {};
      let sliderRows = FD_SLIDERS.map( ( [key, text, low, high, precision, toolTip] ) =>
      {
         let n = fdSlider( this, this.labelWidth, text, low, high, precision, toolTip );
         n.onValueUpdated = value =>
         {
            this.settings[key] = value;
            this.schedulePreview();
         };
         this.sliders[key] = n;
         return n;
      } );
      this.resetButton = button( "Reset", "Go back to the starting adjustments.", () =>
      {
         this.settings = Object.assign( {}, FD_DEFAULTS, { gradient: this.settings.gradient } );
         this.showSettings();
         this.schedulePreview();
      } );

      // 3. Result
      this.showCombo = combo( "What the preview shows. Switch between the first two to compare. Zoom in to 50% or more to see the finest detail. In the third, you should see only " +
                              "grain and soft bumps: if you recognize the nebula in it, lower Caution. The fourth needs part " +
                              "stacks: bright places are real light, dark places cannot be told from noise.", () => this.schedulePreview() );
      FD_VIEWS.forEach( text => this.showCombo.addItem( text ) );
      this.showCombo.currentItem = 0;
      this.createButton = button( "Create image", "Opens the result at full size as a new image. Your original image is not " +
                                  "changed.", () => this.create() );
      this.closeButton = button( "Close", "Close without creating an image. Your adjustments are remembered.", () => this.cancel() );

      this.status = new Label( this );
      this.status.wordWrapping = true;
      this.status.setScaledMinHeight( 90 );

      this.controls = [this.viewCombo, this.analyzeButton, this.resetButton, this.showCombo, this.createButton,
                       this.closeButton, this.framesButton, this.countCombo, this.gradientCombo].concat( this.partCombos, sliderRows );

      let left = new VerticalSizer;
      left.spacing = 8;
      left.add( this.hint );
      left.add( group( "1. Image", row( label( "Image:" ), this.viewCombo ),
                       row( label( "Remove gradient:" ), this.gradientCombo ),
                       ...this.partCombos.map( ( c, i ) => row( label( "Part stack " + (i + 1) + ":" ), c ) ),
                       row( label( "Number to make:" ), this.countCombo ),
                       row( null, this.framesButton ), row( null, this.analyzeButton ) ) );
      left.add( group( "2. Adjust", ...sliderRows, row( null, this.resetButton ) ) );
      left.add( group( "3. Result", row( label( "Preview shows:" ), this.showCombo ) ) );
      left.add( this.status );
      left.addStretch();
      left.add( row( null, this.createButton, this.closeButton ) );

      this.pane = new PreviewPane( this, () => this.schedulePreview() );
      this.sizer = new HorizontalSizer;
      this.sizer.margin = 8;
      this.sizer.spacing = 8;
      this.sizer.add( left );
      this.sizer.add( this.pane, 100 );

      this.showSettings();
      let active = ImageWindow.activeWindow;
      let index = (active && !active.isNull) ? this.views.findIndex( view => view.id == active.mainView.id ) : -1;
      if ( index < 0 && this.views.length > 0 )
         index = 0;
      this.viewCombo.currentItem = index;
      this.selectView( this.views[index] );
      this.adjustToContents();
   }

   // Runs an action and shows its error, if any, without closing the dialog.
   guard( action )
   {
      if ( this.busy )
         return;
      try
      {
         action();
      }
      catch ( x )
      {
         (new MessageBox( x.message || String( x ), FD_TITLE, StdIcon.Error, StdButton.Ok )).execute();
      }
   }

   // Shows a message and blocks the controls while an action runs.
   work( message, action )
   {
      let start = Date.now();
      this.busy = true;
      this.timer.stop();
      this.controls.forEach( c => { c.enabled = false; } );
      this.hint.text = message + " Please wait.";
      CoreApplication.processEvents();
      try
      {
         let result = action();
         Console.writeln( FD_TITLE + ": " + message + " " + ((Date.now() - start)/1000).toFixed( 1 ) + " s" );
         return result;
      }
      finally
      {
         this.controls.forEach( c => { c.enabled = true; } );
         this.busy = false;
         this.updateControls();
         if ( this.pending )
            this.schedulePreview();
      }
   }

   showSettings()
   {
      for ( let key in this.sliders )
         this.sliders[key].setValue( this.settings[key] );
   }

   updateControls()
   {
      this.hint.text = !this.view ? "Open your image in PixInsight, then start this script." :
         !this.channels ? "Next: check the image in section 1, then choose \"Analyze the image\"." :
         (this.pane.zoom < FD_QUICK_ZOOM) ?
         "This is a quick overview. Zoom in to 50% or more to see the finest detail, as in the final image." :
         "Next: move the sliders in section 2 and watch the preview. When you like it, choose \"Create image\".";
      this.framesButton.enabled = !!this.view;
      this.analyzeButton.enabled = !!this.view && !this.channels;
      this.createButton.enabled = !!this.channels;
   }

   // Another image was chosen. Offers the images that can be its part stacks.
   selectView( view )
   {
      this.view = view || null;
      let { same, otherSize } = this.view ? fdPartSources( this.view ) : { same: [], otherSize: [] };
      this.partViews = same;
      this.otherSize = otherSize.filter( v => fdGuessPart( v.id, view.id ) ).map( v => v.id );
      let parts = this.view ? fdGuessParts( same, view.id ) : [];
      this.partCombos.forEach( ( c, i ) =>
      {
         c.clear();
         c.addItem( "None" );
         same.forEach( v => c.addItem( v.id ) );
         c.currentItem = parts[i] ? same.indexOf( parts[i] ) + 1 : 0;
      } );
      this.partsChanged();
   }

   // The input changed, so the earlier analysis is void.
   partsChanged()
   {
      this.timer.stop();
      this.channels = null;
      this.status.text = (this.otherSize.length > 0) ? "Not listed as part stacks, because the size differs from the image: " +
         this.otherSize.join( ", " ) + "." : "";
      this.pane.showMessage( this.view ? "Choose \"Analyze the image\" to see the preview." :
                                         "Open your image in PixInsight, then start this script." );
      this.updateControls();
   }

   makeParts()
   {
      let dialog = new OpenFileDialog;
      dialog.caption = "Choose all calibrated frames of " + this.view.id;
      dialog.multipleSelections = true;
      dialog.loadImageFilters();
      if ( !dialog.execute() )
         return;
      let paths = Array.from( dialog.filePaths || dialog.fileNames || [] ), count = paths.length;
      let made = this.work( "Making the part stacks from " + count + " frames. This can take many minutes; the Process Console " +
                            "shows the progress.", () => fdMakeParts( this.view, paths, FD_COUNTS[this.countCombo.currentItem].count ) );
      made.windows.forEach( window => window.show() );
      this.selectView( this.view );
      this.partCombos.forEach( ( c, i ) =>
      {
         let window = made.windows[i];
         c.currentItem = window ? this.partViews.findIndex( v => v.id == window.mainView.id ) + 1 : 0;
      } );
      this.status.text = "Made " + made.windows.map( window => window.mainView.id ).join( ", " ) + " from " + (count - made.left) +
         " frames" + (made.aligned ? ", aligned to " + this.view.id : "") + "." +
         ((made.left > 0) ? " Frames left out: " + made.left + " (they could not be aligned)." : "") + " Save them to use them again.";
   }

   // The two or four part stacks, or null if none are chosen.
   chosenParts()
   {
      let list = this.partCombos.map( c => this.partViews[c.currentItem - 1] ).filter( v => v );
      if ( list.length == 0 )
         return null;
      if ( list.length != 2 && list.length != 4 )
         throw new Error( "Choose two or four part stacks, or none." );
      if ( new Set( list.map( v => v.id ) ).size < list.length )
         throw new Error( "The same part stack is chosen twice." );
      return list;
   }

   analyze()
   {
      let image = this.view.image;
      if ( Math.min( image.width, image.height ) < 128 )
         throw new Error( "This image is too small. It needs at least 128 pixels on each side." );
      let parts = this.chosenParts();
      if ( fdMedian( this.view ) > FD_LINEAR_MEDIAN &&
           (new MessageBox( this.view.id + " looks stretched. Faint light is easier to tell from noise in the linear image, " +
                            "before stretching. Continue anyway?", FD_TITLE, StdIcon.Warning, StdButton.Yes, StdButton.No )).execute() != StdButton.Yes )
         return;
      let { width: w, height: h } = image, choice = FD_GRADIENTS[this.settings.gradient];
      let corrected = (choice.filter || choice.color) ? this.work( "Removing the gradient with MGC.", () => fdCorrectWithSurvey( this.view, choice ) ) : null;
      this.work( "Analyzing the image.", () =>
      {
         let list = fdIsColor( this.view ) ? [0, 1, 2] : [0];
         let channels = list.map( ( c, i ) =>
         {
            let data = fdReadChannels( image, [c] ), channel = fdAnalyze( corrected ? corrected[i] : data, w, h );
            if ( corrected )
               channel.gradient = fdDifference( data, corrected[i], w, h );
            else if ( choice.terms )
               fdRemoveGradient( channel, w, h, choice.terms );
            return channel;
         } );
         if ( parts )
            channels.forEach( ( c, i ) =>
               fdKnownNoise( c, parts.map( v => fdReadChannels( v.image, [list[i]] ) ), w, h ) );
         channels.forEach( c => fdFindDetail( c, w, h, this.settings ) );
         this.used = Object.assign( {}, this.settings );
         this.stretch = channels.map( c => fdStretchOf( c.original ) );
         this.channels = channels;
      } );
      this.pane.reset( w, h );
      this.report();
      this.updatePreview();
   }

   report()
   {
      let area = Math.max( ...this.channels.map( c => c.area ) );
      let stars = Math.max( ...this.channels.map( c => c.starCount ) );
      let text = [stars + " stars found. They keep their brightness.",
                  this.channels[0].known ? "The noise comes from the part stacks." :
                                           "The noise is estimated from this image alone. If nebula fills most of it, too much is " +
                                           "taken for noise: use part stacks, or lower \"Smooth out bumps\".",
                  "Nebula stands out from the noise in " + Math.round( 100*area ) + "% of the image."];
      let fits = this.channels.map( c => c.gradientFit ).filter( f => f );
      if ( this.channels[0].gradient )
         text.push( "A gradient was removed. Look at \"Gradient that was removed\" in section 3: it must not show the nebula." );
      if ( fits.some( f => f.share < 0.25 || f.sides < 4 ) )
         text.push( "There is little empty sky to find the gradient, so wide nebula may be removed with it. Compare with \"No\", or use " +
                    "\"Gentle\" or MGC." );
      let excess = Math.max( ...this.channels.map( c => c.excess ) );
      if ( excess > 1.3 )
         text.push( "The image has large-scale noise (bumps), " + excess.toFixed( 1 ) + " times what the grain alone would give." );
      let match = this.channels.map( c => c.known ? c.known.match : 1 ).find( m => m < 0.7 || m > 1.4 );
      if ( match )
         text.push( "The grain of the image is " + match.toFixed( 2 ) + " times what the part stacks tell. The noise was scaled to " +
                    "fit. That is fine for a blend of exposures. If noise is left or detail is lost, make the part stacks from all the " +
                    "frames of the image." );
      if ( area < 0.01 )
         text.push( "That is very little. If you know there is nebula, lower Caution and \"Keep the sky dark below\". If it is still " +
                    "missing, the image needs more exposure time." );
      this.status.text = text.join( "\n" );
      text.forEach( t => Console.writeln( FD_TITLE + ": " + t ) );
   }

   schedulePreview()
   {
      // The preview can be moved while tiles are calculated. It follows afterwards.
      this.pending = this.busy;
      if ( !this.channels || this.busy )
         return;
      this.timer.stop();
      this.timer.start();
   }

   // Applies the adjustments that change what counts as noise.
   refresh()
   {
      if ( this.used.caution == this.settings.caution && this.used.bumps == this.settings.bumps )
         return;
      let { width: w, height: h } = this.view.image, settings = Object.assign( {}, this.settings );
      this.work( "Separating light and noise again.", () => this.channels.forEach( c => fdFindDetail( c, w, h, settings ) ) );
      this.used = settings;
      this.report();
   }

   // Calculates the sharp layers of a region, where they are missing.
   finish( region, message )
   {
      let { width: w, height: h } = this.view.image;
      if ( this.channels.every( c => fdMissingTiles( c, w, region ).length == 0 ) )
         return;
      let last = Date.now();
      this.work( message, () => fdFinishTiles( this.channels, w, h, this.settings, region, share =>
      {
         if ( Date.now() - last < 1000 )
            return;
         last = Date.now();
         this.hint.text = message + " " + Math.round( 100*share ) + "%";
         CoreApplication.processEvents();
      } ) );
   }

   updatePreview()
   {
      if ( !this.channels )
         return;
      this.refresh();
      let region = this.pane.region(), scale = Math.min( 1, this.pane.zoom );
      let width = Math.max( 1, Math.round( (region.x1 - region.x0)*scale ) );
      let height = Math.max( 1, Math.round( (region.y1 - region.y0)*scale ) );
      let what = this.showCombo.currentItem, channels = this.channels;
      if ( what == 3 && !channels[0].trust )
      {
         this.pane.showMessage( "Choose part stacks in section 1 and analyze again to see this." );
         return;
      }
      let quick = this.pane.zoom < FD_QUICK_ZOOM;
      if ( !quick && (what == 0 || what == 2) )
         this.finish( region, "Finding the fine detail in the visible area." );
      let pixels = fdCombine( channels, this.settings, this.view.image.width, region, width, height, what, quick );
      if ( !this.output || this.output.mainView.image.width != width || this.output.mainView.image.height != height )
      {
         this.closeOutput();
         this.output = fdNewWindow( width, height, channels.length == 3, "fd_tmp_preview" );
      }
      if ( what == 4 && !channels[0].gradient )
      {
         this.pane.showMessage( "No gradient was removed. Choose how in section 1 and analyze again." );
         return;
      }
      // A gradient is shown from its darkest to its brightest place, the same in every part of the image.
      let least = Infinity, most = -Infinity;
      if ( what == 4 )
         for ( let c of channels )
         {
            let levels = fdBlockLevels( c.gradient.data, c.gradient.width, c.gradient.height, FD_SAMPLE );
            least = levels.reduce( ( a, v ) => Math.min( a, v ), least );
            most = levels.reduce( ( a, v ) => Math.max( a, v ), most );
         }
      let range = Math.max( 1e-9, most - least );
      // The removed noise is shown around middle gray.
      fdWrite( this.output.mainView, pixels, ( v, c ) => (what == 2) ?
         Math.max( 0, Math.min( 1, 0.4 + v/(10*channels[c].pixelNoise) ) ) : (what == 3) ? v : (what == 4) ? 0.1 + 0.8*(v - least)/range : fdStretched( v, this.stretch[c] ) );
      this.pane.showBitmap( this.output.mainView.image.render(), region );
      this.updateControls();
   }

   create()
   {
      this.refresh();
      let { width: w, height: h } = this.view.image, window = null;
      this.finish( { x0: 0, y0: 0, x1: w, y1: h }, "Finding the fine detail in the whole image." );
      this.work( "Creating the image at full size.", () =>
      {
         try
         {
            window = fdNewWindow( w, h, this.channels.length == 3, this.view.id + "_faint" );
            fdWrite( window.mainView, fdCombine( this.channels, this.settings, w, { x0: 0, y0: 0, x1: w, y1: h }, w, h, 0 ) );
            fdCopyMetadata( window, this.view.window );
            window.mainView.stf = this.view.stf;
         }
         catch ( x )
         {
            if ( window )
               window.forceClose();
            throw x;
         }
      } );
      window.show();
      Console.noteln( "* " + FD_TITLE + ": created " + window.mainView.id );
      this.ok();
   }

   closeOutput()
   {
      if ( this.output )
         this.output.forceClose();
      this.output = null;
   }

   dispose()
   {
      this.timer.stop();
      this.closeOutput();
   }
}

// ----------------------------------------------------------------------------
// Entry point
// ----------------------------------------------------------------------------

// Remembered adjustments. Anything missing or out of range gets its default.
function fdCheckSettings( data )
{
   let settings = Object.assign( {}, FD_DEFAULTS );
   if ( data !== null && typeof data == "object" )
      for ( let [key, , low, high] of FD_SLIDERS )
         if ( typeof data[key] == "number" && data[key] >= low && data[key] <= high )
            settings[key] = data[key];
   if ( data !== null && typeof data == "object" && FD_GRADIENTS[data.gradient] )
      settings.gradient = data.gradient;
   return settings;
}

function fdLoadSettings()
{
   let data = null;
   try
   {
      let text = Settings.read( FD_SETTINGS_KEY, DataType.String );
      if ( Settings.lastReadOK && text )
         data = JSON.parse( text );
   }
   catch ( x )
   {
      Console.warningln( "** The last adjustments could not be restored: " + x.message );
   }
   return fdCheckSettings( data );
}

function fdMain()
{
   let dialog = new FaintDetailDialog;
   try
   {
      dialog.execute();
      Settings.write( FD_SETTINGS_KEY, DataType.String, JSON.stringify( dialog.settings ) );
   }
   finally
   {
      dialog.dispose();
   }
}

fdMain();
