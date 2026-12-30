import {getSamplesForGeoJson, getSamples, getSampleMetadataTypes, getSampleTaxonomy, getSampleIndicesForOtu, getSampleMetadataColumn, getSampleDiversity, getRarefactionCurves, getAccumulationCurves, getTaxonomyForAllSamples, getTaxaPrSample, getMostCommonTaxa, TAXON_RANKS, getMetrics} from "../metrics/index.js"
import { fileAtPathExists, getCurrentDatasetVersion, readMetrics, writeMetricsToFile, getProcessingReport} from '../util/filesAndDirectories.js'
import { filterAndValidateCoordinates } from "../validation/coordinates.js"
import config from '../config.js'

export default  (app) => {

    app.get("/dataset/:id/data/geojson", async (req, res) => {

        if (!req.params.id) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                const data =  await getSamplesForGeoJson(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`)
                 const [invalidSamples, features] =  filterAndValidateCoordinates(data)
                let geoJson = {
                    "type": "FeatureCollection",
                    "metadata": { errors: invalidSamples},
                    "features": features /* data?.id.map((id, idx) => {
                        return {
                            "type": "Feature",
                            "geometry": {
                              "type": "Point",
                              "coordinates": [ data.decimalLongitude[idx], data.decimalLatitude[idx]]
                            },
                            "properties": {
                              "id": id
                            }
                          }
                    }) */
                }
                 // console.log(eml)data
                  res.send(geoJson) 
              } catch (error) {
                 // Will throw if lat / lon does not exists
                 // console.log(error)
                  res.sendStatus(404)
              }
          }   
        
    })

    app.get("/dataset/:id/data/samples", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                const data =  await getSamples(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`)
            
                 // console.log(eml)data
                  res.send(data) 
              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    })

    app.get("/dataset/:id/data/sample/metadata/:column", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                const data =  await getSampleMetadataColumn(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`, req.params.column)
            
                 // console.log(eml)data
                  res.send(data) 
              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    })



    app.get("/dataset/:id/data/sample/:index/taxonomy", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                const data =  await getSampleTaxonomy(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`, req.params.index)
            
                 // console.log(eml)data
                  res.send(data) 
              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    })

    // The taxa of all samples at one rank, added up for the barplot
    app.get("/dataset/:id/data/taxonomy/barplot", async (req, res) => {
        const { rank, measure } = req.query;
        if (!TAXON_RANKS.includes(rank) || !['reads', 'otus'].includes(measure)) {
            res.sendStatus(400);
            return;
        }
        try {
            const version = req.query.version || await getCurrentDatasetVersion(req.params.id)
            res.send(await getTaxaPrSample(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`, rank, measure === 'reads'))
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    })

    app.get("/dataset/:id/data/taxonomy/top", async (req, res) => {
        try {
            const version = req.query.version || await getCurrentDatasetVersion(req.params.id)
            res.send(await getMostCommonTaxa(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`))
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    })

    app.get("/dataset/:id/data/taxonomy", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                  const report = await getProcessingReport(req.params.id, version);
                 
                try {
                   const data = await getTaxonomyForAllSamples(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`, report?.summary)
            
                 // console.log(eml)data
                  res.send(data)  
                } catch (error) {
                    if(error.message.includes("Cardinality limit exceeded")){
                        res.status(413).send({ error: error.message })
                    } else {
                        throw error;
                    }
                }  

              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    })

    app.get("/dataset/:id/data/metrics", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                let metrics = await readMetrics(req.params.id, version)
                /* if(!metrics){
                    const h5BiomFileExists = await fileAtPathExists(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`)

                    if(!h5BiomFileExists){
                        res.sendStatus(404)
                        return;
                    } else {
                        metrics =  await getMetrics(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`)
                        await writeMetricsToFile(req.params.id, version, metrics)
                         
                    }
                    
                } */
                  if(metrics){
                    res.send(metrics)
                  } else {
                    res.sendStatus(404)
                  }
                
                 // console.log(eml)data
                 
              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    })

    app.get("/dataset/:id/data/observation/:index", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                const data =  await getSampleIndicesForOtu(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`, req.params.index)
                

                 // console.log(eml)data
                  res.send(data) 
              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    })

    app.get("/dataset/:id/data/sample/datatypes", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                const data =  await getSampleMetadataTypes(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`)
                

                 // console.log(eml)data
                  res.send(data) 
              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    })

    app.get("/dataset/:id/data/diversity", async (req, res) => {
        try {
            const version = req.query.version || await getCurrentDatasetVersion(req.params.id)
            res.send(await getSampleDiversity(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`))
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    })

    // All samples (or some of them, if there are many), or only the one with the index in ?sample=
    app.get("/dataset/:id/data/rarefaction", async (req, res) => {
        const { sample } = req.query;
        if (sample !== undefined && !/^\d+$/.test(sample)) {
            res.sendStatus(400);
            return;
        }
        try {
            const version = req.query.version || await getCurrentDatasetVersion(req.params.id)
            const sampleIndex = sample === undefined ? undefined : Number(sample)
            res.send(await getRarefactionCurves(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`, sampleIndex))
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    })

    // One curve for all samples, or one for each value of the metadata column in ?groupBy=
    app.get("/dataset/:id/data/accumulation", async (req, res) => {
        const { groupBy } = req.query;
        if (groupBy !== undefined && typeof groupBy !== 'string') {
            res.sendStatus(400);
            return;
        }
        try {
            const version = req.query.version || await getCurrentDatasetVersion(req.params.id)
            const result = await getAccumulationCurves(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`, groupBy)
            if (result) {
                res.send(result)
            } else {
                res.status(400).send({ error: `The samples cannot be grouped by ${groupBy}` })
            }
        } catch (error) {
            console.log(error)
            res.sendStatus(500)
        }
    })

/*     app.get("/dataset/:id/data/read-counts", async (req, res) => {

        if (!req.params.id ) {
            res.sendStatus(400);
          } else {
              try {
                  let version = req?.query?.version;
                  if(!version){
                      version = await getCurrentDatasetVersion(req.params.id)
                  } 
                const data =  await getReadCountPrSample(`${config.dataStorage}${req.params.id}/${version}/data.biom.h5`)
                

                 // console.log(eml)data
                  res.send(data) 
              } catch (error) {
                  console.log(error)
                  res.sendStatus(500)
              }
          }   
        
    }) */

    
}