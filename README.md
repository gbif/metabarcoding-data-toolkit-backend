# Metabarcoding Data Toolkit Backend

This is the engine of the [GBIF](https://www.gbif.org/) Metabarcoding Data Toolkit (MDT). It turns OTU/ASV tables from DNA metabarcoding (eDNA) studies into standardised biodiversity data and publishes them to GBIF.org.

**Everything it does is driven through an HTTP API.** The [MDT user interface](https://github.com/gbif/metabarcoding-data-toolkit-ui) is one client of that API, with no special access: every step a user can take there, another client can take too. That could be:

* a script that publishes many datasets, or updates them when the data change
* the last step of a bioinformatics pipeline
* an AI tool that helps researchers prepare and publish their data
* a data portal or lab system that publishes to GBIF on behalf of its users
* an R or Python notebook, or simply `curl`
* a different user interface

A client takes a dataset from raw files to publication in a few calls:

1. [Log in](#authentication), or use an API token made for scripts and tools
2. [Upload and validate](#uploading-and-validating-data-files) the data: Excel, text (TSV/CSV) and fasta files, BIOM 2.1 or [FAIRe](https://fair-edna.github.io/) templates
3. [Map field names](#mapping-field-names-tsv-headers-to-darwin-core-terms) to Darwin Core terms, if they are not standard already
4. [Process](#processing-data) the data into [BIOM](https://biom-format.org/) files, with metrics and, if wanted, taxonomy assigned to the sequences
5. [Add metadata](#creating-dataset-metadata-eml) that describes the dataset
6. [Generate a Darwin Core Archive](#generating-the-dwc-archive), and optionally a [Darwin Core Data Package](#generating-a-dwc-datapackage-optional)
7. [Publish to GBIF.org](#publishing-the-dataset-to-gbiforg), where the dataset gets a DOI

Long-running steps run in the background, and the client asks for their status. The results can be read through the API as well: files to download, and samples, taxonomy, diversity and ordinations as JSON.

To see what the MDT does before writing any code, try the [test installation](https://mdt.gbif-test.org/) or read the [user guide](https://doi.org/10.35035/doc-wkpc-m352).

## Requirements
Node v18 or higher

## Deployment

````
git clone git@github.com:gbif/metabarcoding-data-toolkit-backend.git
cd metabarcoding-data-toolkit-backend
npm install
node server/index.js --credentials /Path/to/credentials.json --organizationfile /Path/to/organizations.json
````

In order to run very large datasets, increase heap space
`export NODE_OPTIONS="--max-old-space-size=6144" # Increase to 6 GB`

Logins are checked against GBIF accounts, after which the MDT issues its own tokens, signed with `tokenSecret` from the credentials file. Make it a random string of at least 32 characters, for example with `openssl rand -base64 48`, and keep it as secret as the rest of that file: anyone who has it can sign in as any user. Changing it logs everyone out. Without a `tokenSecret`, a random one is made at every start, and every login ends when the server restarts.

# API
This section describes the API methods needed to run a dataset through the MDT, from raw data files to a Darwin Core Archive, published to GBIF.org.

In the examples below, the base url of the API is assumed to be `https://mdt.gbif.org/service`. You will need to modify the examples to use the base url of your MDT installation (see the [list of MDT installations](https://doi.org/10.35035/doc-wkpc-m352#mdt_installations)). The base url is the address of the installation followed by `/service`.

Calls that change a dataset need a token, and so does validation. Reading a dataset, its status and its files does not. Valid values for the fields below can be looked up: [Darwin Core terms](https://mdt.gbif.org/service/terms/dwc), [required terms](https://mdt.gbif.org/service/terms/required), [terms that can have a default value](https://mdt.gbif.org/service/terms/defaultvalue), [target genes](https://mdt.gbif.org/service/enum/target-gene), [licenses](https://mdt.gbif.org/service/enum/license) and [file types](https://mdt.gbif.org/service/enum/file-types).

## Authentication
In order to operate the Metabarcoding Data Toolkit through the API, you need to login and get a token:

`curl -u username:password -X 'POST' 'https://mdt.gbif.org/service/auth/login' | jq .token`

This will give you an `AUTHORIZATION_TOKEN` issued by this MDT. It is valid for 2 hours, and each request renews it: the response carries a new one in its `token` header. It ends 24 hours after login at the latest.

For scripts and tools, an API token is easier: create one on your profile page in the MDT (`https://mdt.gbif.org/user-profile/api-tokens`) with a lifetime of 1, 7 or 30 days. It is shown once, gives access to your datasets on this MDT only, is not renewed, and can be revoked on the same page. API tokens end when the MDT restarts.


## Uploading and validating data files
The input formats the MDT accepts, and how files are recognised, are described in [docs/input-formats.md](docs/input-formats.md).

Start by uploading a set of files to the MDT. Replace `@/Path/to/OTU_table.tsv`, `@/Path/to/samples.tsv` etc with the actual paths to your data files.

````
curl 'https://mdt.gbif.org/service/dataset/upload' \
-F 'tables=@/Path/to/OTU_table.tsv' \
-F 'tables=@/Path/to/samples.tsv'  \
-F 'tables=@/Path/to/taxonomy.tsv'  \
-F 'tables=@/Path/to/study.tsv'  \
-H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' 
````
This will return a `DATASET_KEY` (UUID) for the dataset. Add `-F 'datasetTitle=My dataset'` to give the dataset a title from the start.

After uploading the files, validate them. This step is required, as it finds out what each file is and prepares the dataset for processing:

````
curl 'https://mdt.gbif.org/service/validate/<DATASET_KEY>' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'  | jq .files.format
````

If your file names comply with the [naming convention](docs/input-formats.md#file-and-sheet-names), and you have `id` columns in the sample and taxonomy files, the validation should respond with one of the formats listed here: https://mdt.gbif.org/service/enum/format
If the response is `INVALID`, you will probably need to tell the API which file is the OTU table, taxonomy and sample file.

You will do this by posting a simple mapping like the following:
````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/file-types' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data-raw '{"MyArbitraryNamedOTUTable.tsv":"otuTable","MyArbitraryNamedSamples.tsv":"samples","MyArbitraryNamedTaxa.tsv":"taxa","MyArbitraryNamedStudy.txt":"defaultValues"}'
````

Now run the validation again, to verify that the files have been properly mapped to entities.

A [FAIRe](docs/input-formats.md#faire-faire) dataset can hold several assays, and one is processed at a time. The validation lists them in `.files.assayNames`, and the first is used unless you choose another:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/assay' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data-raw '{"assay":"<ASSAY_NAME>"}'
````

Should you need to delete an uploaded file, this can be done like in this example, which will delete the file `taxonomy.tsv` :

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/file/taxonomy.tsv' \
  -X 'DELETE' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

Adding files to an existing dataset is also possible. In this example we are re-uploading `taxonomy.tsv`:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/upload' \
  -X 'PUT' \
  -F 'tables=@/Path/to/taxonomy.tsv'  \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

Adding or deleting a file in a dataset that has been processed removes the generated files. Validate and process it again afterwards.

## Mapping field names (tsv headers) to Darwin Core terms

If you use recognised DWC fields such as `decimalLatitude`, `decimalLongitude`, `eventDate` etc, this step is not needed. However, if you want to translate some of your sample metadata into the extended measurement or fact extension, you will need to post a mapping (see the "measurements" property in the example below). `defaultValues` holds values that are the same for all samples. A new mapping replaces the previous one, so always send all of it.

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/mapping' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data-raw '{"taxa":{"id":"id","kingdom":"kingdom","phylum":"phylum","class":"class","order":"order","family":"family","genus":"genus","DNA_sequence":"sequence","scientificName":"species","verbatimIdentification":"taxpath"},"samples":{"id":"id","decimalLatitude":"Latitude","decimalLongitude":"Longitude","footprintWKT":"polygon","eventDate":"Date"},"defaultValues":{"env_medium":"soil [ENVO:00001998]","target_gene":"ITS2","pcr_primer_forward":"GTGARTCATCGARTCTTTG","pcr_primer_name_forward":"gITS7","pcr_primer_reverse":"TCCTCCGCTTATTGATATGC","pcr_primer_name_reverse":"ITS4","sop":"https://www.biorxiv.org/content/10.1101/2023.08.03.551543v1","seq_meth":"Illumina MiSeq","samplingProtocol":"https://dx.doi.org/10.17504/protocols.io.bp2l69y7klqe/v2","samp_vol_we_dna_ext":"1000 mL","annealingTemp":"69.5","annealingTempUnit":"Degrees Celsius","amplificationReactionVolume":"25","amplificationReactionVolumeUnit":"µl","nucl_acid_ext":"https://dx.doi.org/10.17504/protocols.io.ewov1qyyygr2/v1","nucl_acid_amp":"https://dx.doi.org/10.17504/protocols.io.dm6gp3wpdvzp/v1","lib_layout":"paired","otu_db":"UNITE v9.3"},"measurements":{"surfacetemp_sd_all":{"measurementType":"surfacetemp_sd_all","measurementUnit":"Degrees Celsius","measurementAccuracy":"0.1"}}}'
````

## Processing data

Start processing of the data:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/process' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

It is possible to skip generation of ordination plots by adding a parameter:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/process?skipSimiliarityPlots=true' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

The MDT can also assign taxonomy to the sequences, which replaces the taxonomy in your files. This needs a `target_gene` in the mapping's `defaultValues` that is among the [supported markers](https://mdt.gbif.org/service/enum/supported-markers):

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/process?assignTaxonomy=true' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

The response is `201` when the job has been accepted, and `302` if the dataset is already being processed. The same goes for the archive and the data package below.

The processing status can be retrieved:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/process-status' | jq .status
````
The status can be `queued` or `processing`, and when it is `finished` you can move on to the next steps.
If the status is `failed`, you will need to investigate what went wrong. The log file will be available at `https://mdt.gbif.org/service/dataset/<DATASET_KEY>/log.txt`


## Creating Dataset Metadata (EML)

The Dataset Metadata can be posted as a JSON object. A `title`, a `license`, a `contact` with an `electronicMailAddress` and at least one `creator` are required before an archive or data package can be generated. The response tells whether they are all there (`metadataReady`), and which are not (`metadataMissing`). New metadata replaces the previous.

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/metadata' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' \
  -H 'Content-Type: application/json' \
  --data-raw '{"title":"My first Metabarcoding dataset","license":"CC0","contact":{"givenName":"Thomas Stjernegaard","surName":"Jeppesen","organizationName":"GBIF","electronicMailAddress":"your@email.com","phone":"","userId":"0000-0003-1691-239X","deliveryPoint":"Universitetsparken 15","city":"København Ø","administrativeArea":"","country":"DK"},"description":"A good description of my first Metabarcoding dataset.","creator":[{"givenName":"Thomas Stjernegaard","surName":"Jeppesen","organizationName":"GBIF","electronicMailAddress":"your@email.com","phone":"","userId":"0000-0003-1691-239X","deliveryPoint":"Universitetsparken 15","city":"København Ø","administrativeArea":"","country":"DK"}]}'
````


## Generating the DWC archive

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/dwc' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

The DWC processing status can be retrieved:
````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/dwc-status' | jq .status
````
The status can be `queued` or `processing`, and when it is `finished` you can move on to the next steps. Usually it will take a few seconds.
If the status is `failed`, you will need to investigate what went wrong. The log file will be available at `https://mdt.gbif.org/service/dataset/<DATASET_KEY>/log.txt`.

## Downloading the results

The files that have been generated are listed in `.filesAvailable`:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>' | jq .filesAvailable
````

| File | Content |
|---|---|
| `data.biom.json` | BIOM 1.0 |
| `data.biom.h5` | BIOM 2.1 (HDF5) |
| `taxonomy.tsv` | The assigned taxonomy, if you asked for it |
| `archive.zip` | Darwin Core Archive |
| `dwc-dp.zip` | Darwin Core Data Package |
| `dwc-dp.parquet.zip` | Darwin Core Data Package, with the tables as Parquet |

````
curl -O 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/file/archive.zip'
````


## Testing and validating the Darwin Core Archive

The dwc archive can be tested in the [GBIF test environment](https://www.gbif-test.org/). 

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/register-in-gbif-uat' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' | jq .publishing.gbifUatDatasetKey
````

This will return a `GBIF_UAT_DATASET_KEY` for the test environment. The dataset will be available at `https://www.gbif-test.org/dataset/<GBIF_UAT_DATASET_KEY>`

It is also possible to run a validation report, using the [GBIF data-validator](https://www.gbif.org/tools/data-validator)

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/data-validator' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' | jq .key
````

This will return a `VALIDATION_KEY` from the GBIF data validator. The validation report will be accessible at `https://www.gbif.org/tools/data-validator/<VALIDATION_KEY>`. You will receive an email when the validation has finished.

The data validator is used as your GBIF account, with the GBIF login from when you logged in to the MDT. When that has expired (after about 30 minutes), or when you use an API token, the response is `401 {"error": "gbif-login-required"}`. Log in to GBIF again, with your MDT token in `X-MDT-Token`, and repeat the request:

````
curl -u username:password -X 'POST' 'https://mdt.gbif.org/service/auth/gbif-login' \
  -H 'X-MDT-Token: Bearer <AUTHORIZATION_TOKEN>'
````


## Publishing the dataset to GBIF.org

To publish the dataset to gbif.org, your user account must be an admin within the tool, or the account must be paired with the organization. Once enabled you must provide a `PUBLISHING_ORGANIZATION_KEY`. The organizations you can publish under are listed here:

````
curl 'https://mdt.gbif.org/service/user/organizations' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

Then publish the dataset:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/register-in-gbif-prod?organizationKey=<PUBLISHING_ORGANIZATION_KEY>' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>' | jq .publishing.gbifProdDatasetKey
````

This will return a `GBIF_PROD_DATASET_KEY` for gbif.org. The dataset will be published and available at `https://www.gbif.org/dataset/<GBIF_PROD_DATASET_KEY>`

To update a published dataset, change the files, mapping or metadata, process the data again if files or mapping changed, generate a new archive, and repeat the call above. The dataset keeps its key and DOI on GBIF.org.

A published dataset can be associated with a GBIF network, such as OBIS. The network keys are listed at https://mdt.gbif.org/service/enum/networks

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/network/<NETWORK_KEY>' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

## Generating a DWC datapackage (optional)

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/dwc-dp' \
  -X 'POST' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

The DWC datapackage processing status can be retrieved:
````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>/dwcdp-status' | jq .status
````

## Reading the data

A processed dataset can be read as JSON, under `https://mdt.gbif.org/service/dataset/<DATASET_KEY>/data/`:

| Path | Content |
|---|---|
| `samples` | The samples and their metadata |
| `geojson` | The samples as points on a map |
| `sample/<INDEX>/taxonomy` | The taxa in one sample |
| `taxonomy/barplot?rank=<RANK>&measure=reads` | Taxa in each sample at a rank from `kingdom` to `genus`, by `reads` or `otus` |
| `metrics` | Summary metrics and ordinations |
| `diversity` | Diversity of each sample |
| `rarefaction` | Rarefaction curves, for one sample with `?sample=<INDEX>` |
| `accumulation` | Species accumulation curve, one for each group with `?groupBy=<SAMPLE_FIELD>` |

## Listing and deleting datasets

List your own datasets:

````
curl 'https://mdt.gbif.org/service/user/datasets' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````

Delete a dataset from your list:

````
curl 'https://mdt.gbif.org/service/dataset/<DATASET_KEY>' \
  -X 'DELETE' \
  -H 'Authorization: Bearer <AUTHORIZATION_TOKEN>'
````
