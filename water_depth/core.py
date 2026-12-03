import ee

def estimate_continuous_wsl(flood_mask: ee.Image, dem: ee.Image, aoi: ee.Geometry, scale: int = 10) -> ee.Image:
    """
    Computes a continuous Water Surface Level (WSL) surface by sampling DEM elevations
    along the flood boundary, removing elevation outliers, and interpolating across the domain.
    """
    flood_bin = flood_mask.gt(0)
    
    # 1. Morphological boundary extraction
    kernel = ee.Kernel.square(radius=1)
    boundary = flood_bin.subtract(flood_bin.focalMin(kernel=kernel)).gt(0)
    
    # 2. Extract boundary DEM values
    boundary_dem = dem.updateMask(boundary)
    
    # 3. Local statistical smoothing (eliminating building/canopy DSM spikes)
    # Uses 50th percentile (median) to ignore high DSM outliers in urban areas
    smooth_wsl = boundary_dem.reduceNeighborhood(
        reducer=ee.Reducer.median(),
        kernel=ee.Kernel.circle(radius=100, units="meters"),
        skipMasked=False
    )
    
    # Fallback to local flood zone lower-quartile elevation for interior open water pixels
    interior_fallback = dem.updateMask(flood_bin).reduceNeighborhood(
        reducer=ee.Reducer.percentile([25]), # conservative lower quartile
        kernel=ee.Kernel.circle(radius=200, units="meters")
    )
    
    wsl_surface = smooth_wsl.unmask(interior_fallback)
    return wsl_surface.updateMask(flood_bin)


def calculate_fine_water_depth(wsl_surface: ee.Image, dem: ee.Image, flood_mask: ee.Image) -> ee.Image:
    """
    Computes continuous depth H = WSL - DEM in meters with float32 precision.
    Masks non-flooded pixels or dry high-elevation pixels inside the mask as NoData.
    """
    flood_bin = flood_mask.gt(0)
    raw_depth = wsl_surface.subtract(dem).rename("water_depth_m")
    
    # Retain depth values greater than 0.01 meters (1 cm)
    valid_depth = raw_depth.updateMask(raw_depth.gt(0.01).And(flood_bin))
    return valid_depth
